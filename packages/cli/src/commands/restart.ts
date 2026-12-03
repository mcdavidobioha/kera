import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import {
  listRuntimeInstances,
  listRuntimeLaunches,
  stopRuntimeInstances,
  type RuntimeLaunch,
} from '@kera-internal/core';
import { CliError, integer, jsonOption, parseCommand } from '../input.js';
import { json, write } from '../output.js';

const startTimeoutMs = 10_000;
const tunnelTimeoutMs = 10_000;
const pollMs = 100;

type Restarted = {
  ok: true;
  oldPid: number;
  pid: number;
  mode: RuntimeLaunch['mode'];
  proxyUrl: string | null;
  dashboardUrl: string | null;
  tunnelUrl: string | null;
};
type Failed = { ok: false; oldPid: number; mode: RuntimeLaunch['mode']; error: string };

// The registry keeps targets redacted, so a target carrying secrets cannot be replayed.
const redactedTarget = /\[REDACTED\]|%5BREDACTED%5D/i;

function startupArguments(launch: RuntimeLaunch): string[] | undefined {
  if (launch.targetUrl !== undefined && redactedTarget.test(launch.targetUrl)) return undefined;
  if (launch.mode === 'ui') {
    return [
      'ui',
      '--port',
      String(launch.listenPort),
      ...(launch.targetUrl === undefined ? [] : ['--target', launch.targetUrl]),
    ];
  }
  if (launch.targetUrl === undefined) return undefined;
  return [
    'listen',
    launch.targetUrl,
    '--port',
    String(launch.listenPort),
    '--host',
    launch.listenHost,
    ...(!launch.dashboardEnabled
      ? ['--no-dashboard']
      : launch.uiPort === undefined
        ? []
        : ['--ui-port', String(launch.uiPort)]),
    ...(launch.tunnelEnabled ? ['--tunnel'] : []),
  ];
}

async function restartInstance(oldPid: number, launch: RuntimeLaunch): Promise<Restarted | Failed> {
  const failed = (error: string): Failed => ({ ok: false, oldPid, mode: launch.mode, error });
  const args = startupArguments(launch);
  const entrypoint = process.argv[1];
  if (!args || !entrypoint) {
    return failed(
      'Its target URL contains values Kera does not store. Stop it and start it again manually.',
    );
  }
  const { results } = await stopRuntimeInstances(undefined, { pid: oldPid }, false);
  if (results[0]?.state !== 'stopped') {
    return failed('The old process did not stop within 3 seconds. Check kera status.');
  }

  const state = { exited: false };
  const child = spawn(process.execPath, [entrypoint, ...args], {
    stdio: 'ignore',
    detached: true,
    env: { ...process.env, KERA_DATA_DIR: launch.dataDir, KERA_NO_OPEN: 'true' },
  });
  const markExited = () => {
    state.exited = true;
  };
  child.once('exit', markExited);
  child.once('error', markExited);
  child.unref();
  const pid = child.pid;
  if (pid === undefined) return failed('Kera could not start the replacement process.');

  const lookup = async () => (await listRuntimeInstances(launch.dataDir, { pid }))[0];
  const startDeadline = performance.now() + startTimeoutMs;
  let started = await lookup();
  while (!started) {
    if (state.exited || performance.now() > startDeadline) {
      return failed(
        `The replacement did not start. Run kera ${args.join(' ')} to see why (a port may still be in use).`,
      );
    }
    await delay(pollMs);
    started = await lookup();
  }
  if (launch.tunnelEnabled) {
    const tunnelDeadline = performance.now() + tunnelTimeoutMs;
    while (!started.tunnelUrl && performance.now() < tunnelDeadline) {
      await delay(pollMs);
      started = (await lookup()) ?? started;
    }
  }
  return {
    ok: true,
    oldPid,
    pid,
    mode: launch.mode,
    proxyUrl: started.proxyUrl,
    dashboardUrl: started.dashboardUrl,
    tunnelUrl: started.tunnelUrl,
  };
}

export async function restart(args: string[]): Promise<void> {
  const { values } = parseCommand(args, {
    ...jsonOption,
    port: { type: 'string' },
    pid: { type: 'string' },
    all: { type: 'boolean' },
  });
  const port = values.port === undefined ? undefined : integer(values.port, 1, 65_535, '--port');
  const pid = values.pid === undefined ? undefined : integer(values.pid, 1, 2_147_483_647, '--pid');
  if (values.all && (port !== undefined || pid !== undefined)) {
    throw new CliError('Use --all on its own, or select an instance with --port or --pid.');
  }

  const filter = { port, pid, excludePid: process.pid };
  const matches = await listRuntimeLaunches(undefined, filter);
  if (matches.length > 1 && !values.all) {
    throw new CliError(
      'More than one Kera instance matches. Use kera status, then specify --port, --pid, or --all.',
    );
  }
  const results: (Restarted | Failed)[] = [];
  for (const { instance, launch } of matches) {
    results.push(await restartInstance(instance.pid, launch));
  }

  const mcpOnly =
    matches.length === 0 && (await listRuntimeInstances(undefined, filter)).length > 0;
  const note = mcpOnly
    ? 'Only MCP servers are running. Your MCP client restarts them: reload its MCP servers.'
    : undefined;
  const ok = results.every((result) => result.ok);
  if (values.json) {
    write(json({ ok, results, ...(note ? { note } : {}) }));
  } else if (note) {
    write(note);
  } else if (!results.length) {
    write('No running Kera listen or ui instance found');
  } else {
    for (const result of results) {
      if (!result.ok) {
        console.error(
          `Could not restart kera ${result.mode} (${String(result.oldPid)}): ${result.error}`,
        );
        continue;
      }
      write(`Restarted kera ${result.mode} (${String(result.oldPid)} → ${String(result.pid)})`);
      if (result.proxyUrl) write(`  Proxy:     ${result.proxyUrl}`);
      if (result.dashboardUrl) write(`  Dashboard: ${result.dashboardUrl}`);
      if (result.tunnelUrl) write(`  Tunnel:    ${result.tunnelUrl}`);
    }
  }
  if (!ok) process.exitCode = 1;
}
