import { listRuntimeInstances } from '@kera-internal/core';
import { z } from 'zod';
import { defineTool } from './tool.js';

export function getStatusTool(dataDir: string) {
  return defineTool(
    {
      name: 'get_status',
      description:
        'List running Kera instances in this data directory, with their local URLs and uptime.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    z.object({}).strict(),
    async () => ({ ok: true, instances: await listRuntimeInstances(dataDir) }),
  );
}
