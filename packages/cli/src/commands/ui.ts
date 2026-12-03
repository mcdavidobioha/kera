import { once } from 'node:events';
import { homedir } from 'node:os';
import {
  DASHBOARD_HOST,
  loadUiPort,
  registerRuntimeInstance,
  redactUrl,
  rejectSelfTarget,
  type KeraConfig,
  type KeraService,
} from '@kera-internal/core';
import { startDashboard, type DashboardContext } from '@kera-internal/dashboard';
import { openBrowser } from '../browser.js';
import { CliError, parseCommand, targetFromArgument } from '../input.js';
import { openTraffic, startupConfig } from '../traffic.js';

export function dashboardPort(flag?: string): number {
  try {
    return loadUiPort(flag);
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : 'Invalid dashboard port.');
  }
}

export async function checkDashboardTarget(config: KeraConfig, listenPort: number) {
  try {
    await rejectSelfTarget({ listenHost: DASHBOARD_HOST, listenPort }, new URL(config.targetUrl));
  } catch {
    throw new CliError(
      'The upstream target cannot point to the dashboard. Check --ui-port and the target URL.',
    );
  }
}

export function dashboardContext({
  version,
  proxyAddress,
  targetUrl,
  dataDir,
  maxStoredRequests,
}: Omit<DashboardContext, 'targetUrl'> & { targetUrl?: string | undefined }): DashboardContext {
  const home = homedir();
  return {
    version,
    proxyAddress,
    targetUrl: targetUrl === undefined ? null : redactUrl(targetUrl),
    dataDir:
      dataDir === home || dataDir.startsWith(`${home}/`)
        ? `~${dataDir.slice(home.length)}`
        : dataDir,
    maxStoredRequests,
  };
}

export async function launchDashboard(
  service: KeraService,
  port: number,
  context: DashboardContext,
  runtime: { dataDir: string; stopSelf: () => void },
) {
  try {
    return await startDashboard(service, {
      port,
      context,
      runtime,
      assetsDirectory: new URL('./ui/', import.meta.url),
    });
  } catch (error) {
    throw new CliError(
      error instanceof Error ? error.message : 'Kera could not start its dashboard.',
    );
  }
}

export async function ui(args: string[], version: string): Promise<void> {
  const { values } = parseCommand(args, {
    port: { type: 'string' },
    'ui-port': { type: 'string' },
    target: { type: 'string' },
    'no-open': { type: 'boolean' },
  });
  const port = dashboardPort(values.port ?? values['ui-port']);
  const target = values.target ?? process.env.KERA_TARGET_URL;
  const config = target
    ? await startupConfig({ targetUrl: targetFromArgument(target), tunnel: false })
    : undefined;
  if (config) await checkDashboardTarget(config, port);
  const traffic = openTraffic(config);
  const controller = new AbortController();
  const stopped = once(controller.signal, 'abort');
  const stop = () => {
    controller.abort();
  };
  process.on('SIGINT', stop).on('SIGTERM', stop);
  let runtime: Awaited<ReturnType<typeof registerRuntimeInstance>> | undefined;
  try {
    const dashboard = await launchDashboard(
      traffic.service,
      port,
      dashboardContext({
        version,
        proxyAddress: null,
        targetUrl: config?.targetUrl,
        dataDir: traffic.dataDir,
        maxStoredRequests: traffic.maxStoredRequests,
      }),
      { dataDir: traffic.dataDir, stopSelf: stop },
    );
    try {
      if (!controller.signal.aborted) {
        runtime = await registerRuntimeInstance(
          traffic.dataDir,
          {
            mode: 'ui',
            listenHost: DASHBOARD_HOST,
            listenPort: port,
            uiPort: port,
            targetUrl: config?.targetUrl,
            dashboardEnabled: true,
            tunnelEnabled: false,
            dataDir: traffic.dataDir,
          },
          stop,
        );
        console.error(`Kera dashboard: ${dashboard.url}`);
        openBrowser(dashboard.url, { noOpen: values['no-open'] });
        await stopped;
      }
    } finally {
      await dashboard.close();
    }
  } finally {
    try {
      traffic.close();
    } finally {
      try {
        await runtime?.close();
      } finally {
        process.off('SIGINT', stop).off('SIGTERM', stop);
      }
    }
  }
}
