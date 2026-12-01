import { once } from 'node:events';
import {
  DASHBOARD_HOST,
  loadUiPort,
  registerRuntimeInstance,
  rejectSelfTarget,
  type KeraConfig,
  type KeraService,
} from '@kera-internal/core';
import { startDashboard } from '@kera-internal/dashboard';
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

export async function launchDashboard(service: KeraService, port: number) {
  try {
    return await startDashboard(service, {
      port,
      assetsDirectory: new URL('./ui/', import.meta.url),
    });
  } catch (error) {
    throw new CliError(
      error instanceof Error ? error.message : 'Kera could not start its dashboard.',
    );
  }
}

export async function ui(args: string[]): Promise<void> {
  const { values } = parseCommand(args, {
    port: { type: 'string' },
    'ui-port': { type: 'string' },
    target: { type: 'string' },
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
    const dashboard = await launchDashboard(traffic.service, port);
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
          },
          stop,
        );
        console.error(`Kera dashboard: ${dashboard.url}`);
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
