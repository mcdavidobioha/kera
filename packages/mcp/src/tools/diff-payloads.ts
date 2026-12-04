import { z } from 'zod';
import { requestIdSchema, type KeraService } from '@kera-internal/core';
import { defineTool } from './tool.js';

export function diffPayloadsTool(service: KeraService) {
  return defineTool(
    {
      name: 'diff_payloads',
      description:
        'Compare two captured JSON request bodies by ID. Returns a bounded diff with sensitive values masked.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    z.object({ id_a: requestIdSchema, id_b: requestIdSchema }).strict(),
    ({ id_a, id_b }) => service.diffPayloads(id_a, id_b),
  );
}
