import {
  listRuntimeInstances,
  runtimePidSchema,
  runtimePortSchema,
  stopRuntimeInstances,
} from '@kera-internal/core';
import { z } from 'zod';
import { defineTool } from './tool.js';

export function stopServerTool(dataDir: string) {
  return defineTool(
    {
      name: 'stop_server',
      description:
        'Preview matching Kera instances in this data directory. Ask the user to approve the scope, then call again with confirm: true to stop them gracefully. The current MCP process is excluded unless include_self is true.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    z
      .object({
        port: runtimePortSchema.optional(),
        pid: runtimePidSchema.optional(),
        include_self: z.boolean().default(false),
        confirm: z.boolean().default(false),
      })
      .strict(),
    async ({ port, pid, include_self, confirm }) => {
      const filter = { port, pid };
      if (!confirm) {
        const instances = await listRuntimeInstances(dataDir, {
          ...filter,
          excludePid: include_self ? undefined : process.pid,
        });
        return { ok: true, confirmationRequired: true, instances };
      }

      const [self] =
        include_self && (pid === undefined || pid === process.pid)
          ? await listRuntimeInstances(dataDir, { port, pid: process.pid })
          : [];
      const { instances, results } = await stopRuntimeInstances(dataDir, filter, true);
      return {
        ok: results.every(({ state }) => state === 'stopped'),
        confirmationRequired: false,
        instances: self ? [...instances, self] : instances,
        results,
        selfShutdownScheduled: self !== undefined,
      };
    },
  );
}
