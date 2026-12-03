import { type Server } from 'node:http';
import { emitKeypressEvents } from 'node:readline';
import {
  closeProxy,
  CloudflaredTunnel,
  redactUrl,
  registerRuntimeInstance,
  startProxyServer,
  type KeraConfig,
  type KeraService,
  type RequestListItem,
} from '@kera-internal/core';
import { openBrowser } from '../browser.js';
import { CliError, jsonOption, parseCommand, targetFromArgument } from '../input.js';
import { json, row, tableHeader, terminalText, useColor, write } from '../output.js';
import { openTraffic, startupConfig } from '../traffic.js';
import { replayOutcome, replayStatus } from './replay.js';
import { checkDashboardTarget, dashboardContext, dashboardPort, launchDashboard } from './ui.js';

const pollIntervalMs = 200;
const feedLimit = 1000;

export async function listen(args: string[], version: string): Promise<void> {
  const { values, positionals } = parseCommand(
    args,
    {
      ...jsonOption,
      port: { type: 'string' },
      host: { type: 'string' },
      tunnel: { type: 'boolean' },
      dashboard: { type: 'boolean' },
      'no-dashboard': { type: 'boolean' },
      'no-open': { type: 'boolean' },
      'ui-port': { type: 'string' },
    },
    1,
  );
  const target = positionals[0];
  if (!target) throw new CliError('Specify the upstream port or HTTP(S) URL.');
  const config = await startupConfig({
    targetUrl: targetFromArgument(target),
    listenPort: values.port,
    listenHost: values.host,
    tunnel: values.tunnel ?? false,
  });
  if (values.dashboard && values['no-dashboard']) {
    throw new CliError('Use either --dashboard or --no-dashboard, not both.');
  }
  if (values['no-dashboard'] && values['ui-port'] !== undefined) {
    throw new CliError('--ui-port cannot be combined with --no-dashboard.');
  }
  const dashboardEnabled = !values['no-dashboard'];
  // An explicitly requested port must work; the default one may be taken by another process.
  const explicitPort = values['ui-port'] !== undefined || process.env.KERA_UI_PORT !== undefined;
  let uiPort = dashboardEnabled ? dashboardPort(values['ui-port']) : undefined;
  if (uiPort !== undefined) {
    try {
      await checkDashboardTarget(config, uiPort);
    } catch (error) {
      if (explicitPort) throw error;
      console.error(`Kera dashboard not started: the upstream target uses port ${String(uiPort)}.`);
      uiPort = undefined;
    }
  }
  await liveFeed(config, {
    listen: true,
    json: values.json ?? false,
    dashboardEnabled,
    uiPort,
    explicitPort,
    noOpen: values['no-open'] ?? false,
    version,
  });
}

export async function tui(args: string[]): Promise<void> {
  const { values } = parseCommand(args, { ...jsonOption, target: { type: 'string' } });
  const target = values.target ?? process.env.KERA_TARGET_URL;
  const config = target
    ? await startupConfig({ targetUrl: targetFromArgument(target), tunnel: false })
    : undefined;
  await liveFeed(config, { listen: false, json: values.json ?? false });
}

type FeedOptions = {
  listen: boolean;
  json: boolean;
  dashboardEnabled?: boolean;
  uiPort?: number | undefined;
  explicitPort?: boolean;
  noOpen?: boolean;
  version?: string;
};

async function liveFeed(config: KeraConfig | undefined, options: FeedOptions): Promise<void> {
  let runtime: Awaited<ReturnType<typeof registerRuntimeInstance>> | undefined;
  const tunnel =
    options.listen && config
      ? new CloudflaredTunnel(config.dataDir, (url) => runtime?.updateTunnelUrl(url))
      : undefined;
  const traffic = openTraffic(config, tunnel);
  const controller = new AbortController();
  const stopped = () => controller.signal.aborted;
  const stop = () => {
    controller.abort();
  };
  process.on('SIGINT', stop).on('SIGTERM', stop);
  process.stdout.on('error', stop);
  let proxy: Server | undefined;
  let dashboard: Awaited<ReturnType<typeof launchDashboard>> | undefined;
  function startTunnel() {
    if (
      !tunnel ||
      !config ||
      controller.signal.aborted ||
      ['starting', 'active'].includes(tunnel.getStatus().state)
    ) {
      return;
    }
    void tunnel.start(config.listenPort).then(
      ({ url }) => {
        console.error(`Public webhook URL: ${url}`);
      },
      // A failed start reports itself through the tunnel, and turning the tunnel off rejects a
      // pending start on purpose.
      () => undefined,
    );
  }
  try {
    const initial = traffic.service.listRequests({ limit: feedLimit });
    let heading = 'Kera traffic monitor';
    if (options.listen && config) {
      proxy = await startProxyServer(config, traffic.repository);
      if (stopped()) return;
      const address = `${config.listenHost.includes(':') ? `[${config.listenHost}]` : config.listenHost}:${String(config.listenPort)}`;
      if (options.uiPort !== undefined) {
        try {
          dashboard = await launchDashboard(
            traffic.service,
            options.uiPort,
            dashboardContext({
              version: options.version ?? '0.0.0-dev',
              proxyAddress: address,
              targetUrl: config.targetUrl,
              dataDir: traffic.dataDir,
              maxStoredRequests: traffic.maxStoredRequests,
            }),
            { dataDir: traffic.dataDir, stopSelf: stop },
          );
        } catch (error) {
          if (options.explicitPort) throw error;
          console.error(
            `Kera dashboard not started: port ${String(options.uiPort)} is not available. Use --ui-port to choose another port.`,
          );
        }
        if (stopped()) return;
      }
      runtime = await registerRuntimeInstance(
        config.dataDir,
        {
          mode: 'listen',
          listenHost: config.listenHost,
          listenPort: config.listenPort,
          uiPort: dashboard ? options.uiPort : undefined,
          targetUrl: config.targetUrl,
          dashboardEnabled: options.dashboardEnabled ?? false,
          tunnelEnabled: config.tunnel,
          dataDir: config.dataDir,
        },
        stop,
        tunnel && {
          state: () => tunnel.getStatus().state,
          start: startTunnel,
          stop: () => {
            void tunnel.close();
          },
        },
      );
      if (stopped()) return;
      heading = `Kera listening on ${address} → ${terminalText(redactUrl(config.targetUrl))}`;
      console.error(heading);
      console.error(`Kera proxy: http://${address}`);
      if (dashboard) {
        console.error(`Kera dashboard: ${dashboard.url}`);
        openBrowser(dashboard.url, { noOpen: options.noOpen });
      }
      if (tunnel && config.tunnel) startTunnel();
    } else {
      console.error('Kera traffic monitor is ready.');
    }

    await streamTraffic(
      traffic.service,
      initial,
      heading,
      options,
      controller,
      config !== undefined,
    );
  } finally {
    controller.abort();
    const results = await Promise.allSettled([
      tunnel?.close(),
      proxy && closeProxy(proxy),
      dashboard?.close(),
    ]);
    try {
      traffic.close();
    } finally {
      try {
        await runtime?.close();
      } finally {
        process.off('SIGINT', stop).off('SIGTERM', stop);
        process.stdout.off('error', stop);
      }
    }
    if (results.some((result) => result.status === 'rejected')) {
      console.error('Kera could not fully close its tunnel, proxy, or dashboard listener.');
      process.exitCode = 1;
    }
  }
}

async function streamTraffic(
  service: KeraService,
  initial: RequestListItem[],
  heading: string,
  options: FeedOptions,
  controller: AbortController,
  canReplay: boolean,
): Promise<void> {
  const output = process.stdout;
  const input = process.stdin;
  const interactive = !options.json && input.isTTY && output.isTTY && process.env.TERM !== 'dumb';
  let last = new Set(initial.map(({ id }) => id));
  let rows = options.listen ? [] : initial;
  let message = '';
  let pendingId: string | undefined;
  let replay: Promise<void> | undefined;
  const wasRaw = input.isRaw;
  const color = useColor();
  const stop = () => {
    controller.abort();
  };

  function render() {
    const height = Math.max(0, (output.rows || 24) - 5);
    const width = output.columns || 100;
    const table = rows.slice(0, height).map((item) => row(item, color, width));
    output.write(
      [
        '\x1b[H' + terminalText(heading, width),
        terminalText('r replay last failed request · c clear screen · q quit', width),
        terminalText(message, width),
        tableHeader(width),
        ...table,
        '\x1b[J',
      ].join('\r\n'),
    );
  }

  function tick() {
    if (output.writableNeedDrain) return;
    try {
      const current = service.listRequests({ limit: feedLimit });
      const added = current.filter(({ id }) => !last.has(id));
      if (interactive) {
        const visible = new Set(rows.map(({ id }) => id));
        const next = current.filter(({ id }) => visible.has(id) || !last.has(id));
        if (added.length || next.length !== rows.length) {
          rows = next;
          render();
        }
      } else if (added.length) {
        write(
          added
            .reverse()
            .map((item) => (options.json ? json(item) : row(item, false)))
            .join('\n'),
        );
      }
      last = new Set(current.map(({ id }) => id));
    } catch {
      console.error('Kera could not read the live feed. Check the local SQLite database.');
      process.exitCode = 1;
      stop();
    }
  }

  function keypress(text: string, key?: { name?: string; ctrl?: boolean }) {
    if (text === 'q' || (key?.ctrl && key.name === 'c')) {
      stop();
      return;
    }
    if (pendingId) {
      const id = pendingId;
      pendingId = undefined;
      if (text === 'y') {
        message = 'Replaying…';
        replay = replayOutcome(service, id)
          .then(
            (result) => {
              message = replayStatus(result);
            },
            () => {
              message = 'Replay failed. Check the target and local database.';
            },
          )
          .finally(() => {
            replay = undefined;
            if (!controller.signal.aborted) render();
          });
      } else message = 'Replay cancelled.';
    } else if (text === 'c') {
      rows = [];
      message = '';
    } else if (text === 'r' && !replay) {
      try {
        const [failed] = service.listRequests({ failed: true, limit: 1 });
        pendingId = canReplay ? failed?.id : undefined;
        message = pendingId
          ? `Replay ${terminalText(pendingId, 24)}? May repeat upstream side effects. [y/N]`
          : canReplay
            ? 'No failed capture to replay.'
            : 'Set --target or KERA_TARGET_URL to enable replay.';
      } catch {
        message = 'Could not find the last failed capture.';
      }
    }
    render();
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    if (interactive) {
      emitKeypressEvents(input);
      input.setRawMode(true);
      input.on('keypress', keypress).once('end', stop).resume();
      output.on('resize', render);
      output.write('\x1b[?1049h\x1b[?25l');
      render();
    }
    if (controller.signal.aborted) return;
    timer = setInterval(tick, pollIntervalMs);
    await new Promise<void>((resolve) => {
      controller.signal.addEventListener(
        'abort',
        () => {
          resolve();
        },
        { once: true },
      );
    });
  } finally {
    clearInterval(timer);
    if (interactive) {
      input.off('keypress', keypress).off('end', stop).setRawMode(wasRaw);
      input.pause();
      output.off('resize', render);
      output.write('\x1b[?25h\x1b[?1049l');
    }
    await replay;
  }
}
