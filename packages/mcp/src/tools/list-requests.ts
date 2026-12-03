import { z } from 'zod';
import { statusSchema, type KeraService } from '@kera-internal/core';
import { defineTool } from './tool.js';

export function listRequestsTool(service: KeraService) {
  return defineTool(
    {
      name: 'list_requests',
      description:
        'List recent capture summaries. Captures the user flagged for you in the dashboard come first (flagged: true); look at those first. A null status matches captures without an upstream response. Results may be shortened to fit the output budget.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    z
      .object({
        limit: z.number().int().min(1).max(1000).optional(),
        status: statusSchema.nullable().optional(),
        provider: z.string().max(256).optional(),
        path_contains: z.string().max(2048).optional(),
      })
      .strict(),
    ({ limit, status, provider, path_contains }) => {
      const matches = service.listRequests({
        flaggedFirst: true,
        ...(limit === undefined ? {} : { limit }),
        ...(status === undefined ? {} : { status }),
        ...(provider === undefined ? {} : { provider }),
        ...(path_contains === undefined ? {} : { pathContains: path_contains }),
      });
      const requests: typeof matches = [];
      let remaining = 24 * 1024;
      for (const match of matches) {
        const bytes = Buffer.byteLength(JSON.stringify(match)) + 1;
        if (bytes > remaining) break;
        requests.push(match);
        remaining -= bytes;
      }
      return { ok: true, requests, truncated: requests.length < matches.length };
    },
  );
}
