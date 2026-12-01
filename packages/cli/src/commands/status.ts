import { listRuntimeInstances } from '@kera-internal/core';
import { jsonOption, parseCommand } from '../input.js';
import { json, terminalText, write } from '../output.js';

export async function status(args: string[]) {
  const { values } = parseCommand(args, jsonOption);
  const instances = await listRuntimeInstances();
  if (values.json) {
    write(json({ instances }));
    return;
  }
  if (!instances.length) {
    write('No active Kera instances running');
    return;
  }
  write(
    instances
      .map((instance) => {
        const addresses = [
          instance.proxyUrl && `proxy ${instance.proxyUrl}`,
          instance.dashboardUrl && `dashboard ${instance.dashboardUrl}`,
          instance.tunnelUrl && `tunnel ${instance.tunnelUrl}`,
        ]
          .filter(Boolean)
          .join(' · ');
        return `${String(instance.pid)}  ${instance.mode}  ${terminalText(addresses, 320)}  up ${String(Math.floor(instance.uptimeMs / 1000))}s`;
      })
      .join('\n'),
  );
}
