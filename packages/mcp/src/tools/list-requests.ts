import { z } from 'zod';
import { ageInMinutesSchema, statusSchema, type KeraService } from '@kera-internal/core';
import { defineTool } from './tool.js';

export function listRequestsTool(service: KeraService) {
  return defineTool(
    {
      name: 'list_requests',
      description:
        'List recent capture summaries. Captures the user flagged for you in the dashboard come first (flagged: true); look at those first. A null status matches captures without an upstream response. method is an exact HTTP method; since_minutes keeps captures newer than that age; failed keeps 4xx/5xx or errored captures; search matches ID, method, path, provider, or event type, and with search_body also small complete text bodies, headers, and errors. Results may be shortened to fit the output budget.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    z
      .object({
        limit: z.number().int().min(1).max(1000).optional(),
        status: statusSchema.nullable().optional(),
        provider: z.string().max(256).optional(),
        path_contains: z.string().max(2048).optional(),
        method: z.string().min(1).max(32).optional(),
        since_minutes: ageInMinutesSchema.optional(),
        failed: z.boolean().optional(),
        search: z.string().min(1).max(2048).optional(),
        search_body: z.boolean().optional(),
      })
      .strict(),
    ({
      limit,
      status,
      provider,
      path_contains,
      method,
      since_minutes,
      failed,
      search,
      search_body,
    }) => {
      const matches = service.listRequests({
        flaggedFirst: true,
        ...(limit === undefined ? {} : { limit }),
        ...(status === undefined ? {} : { status }),
        ...(provider === undefined ? {} : { provider }),
        ...(path_contains === undefined ? {} : { pathContains: path_contains }),
        ...(method === undefined ? {} : { method }),
        ...(since_minutes === undefined ? {} : { sinceMinutes: since_minutes }),
        ...(failed === undefined ? {} : { failed }),
        ...(search === undefined ? {} : { search }),
        ...(search_body === undefined ? {} : { searchBody: search_body }),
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
