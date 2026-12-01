import { stopRuntimeInstances } from '@kera-internal/core';
import { CliError, integer, jsonOption, parseCommand } from '../input.js';
import { json, write } from '../output.js';

export async function stop(args: string[]) {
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

  const { ambiguous, results } = await stopRuntimeInstances(
    undefined,
    { port, pid },
    values.all ?? false,
  );
  if (ambiguous) {
    throw new CliError(
      'More than one Kera instance matches. Use kera status, then specify --port, --pid, or --all.',
    );
  }
  const ok = results.every(({ state }) => state === 'stopped');
  if (values.json) {
    write(json({ ok, results }));
  } else if (!results.length) {
    write('No running Kera instance found');
  } else {
    for (const { pid, state } of results) {
      switch (state) {
        case 'stopped':
          write(`Stopped Kera instance ${String(pid)}.`);
          break;
        case 'timeout':
          console.error(
            `Kera instance ${String(pid)} did not exit within 3 seconds. Check kera status.`,
          );
          break;
        case 'unavailable':
          console.error(
            `Kera instance ${String(pid)} could not acknowledge shutdown. Check kera status.`,
          );
          break;
      }
    }
  }
  if (!ok) process.exitCode = 1;
}
