import { z } from 'zod';
import type { KeraService } from '../../core/services/kera-service.js';
import { requestIdSchema } from '../../core/db/request-record.js';
import { defineTool } from './tool.js';

export function diffPayloadsTool(service: KeraService) {
  return defineTool(
    {
      name: 'diff_payloads',
      description:
        'Compare two captured JSON request bodies by ID. Returns a bounded diff with sensitive values masked.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    z.object({ id_a: requestIdSchema, id_b: requestIdSchema }).strict(),
    ({ id_a, id_b }) => service.diffPayloads(id_a, id_b),
  );
}
