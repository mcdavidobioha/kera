import { z } from 'zod';
import { requestIdSchema, type KeraService } from '@kera-internal/core';
import { defineTool } from './tool.js';

export function replayRequestTool(service: KeraService) {
  return defineTool(
    {
      name: 'replay_request',
      description:
        'Send a captured request once to the configured target. Ask before replaying with external side effects. An optional UTF-8 string replaces the body; null removes it. Changing a signed body can return a signature warning.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    z
      .object({
        id: requestIdSchema,
        override_body: z
          .string()
          .max(8 * 1024 * 1024)
          .nullable()
          .optional(),
        override_headers: z
          .record(z.string(), z.union([z.string(), z.array(z.string())]))
          .optional(),
      })
      .strict(),
    ({ id, override_body, override_headers }) =>
      service.replayRequest(id, {
        ...(override_body === undefined ? {} : { overrideBody: override_body }),
        ...(override_headers === undefined ? {} : { overrideHeaders: override_headers }),
      }),
  );
}
