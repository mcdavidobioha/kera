import { z } from 'zod';
import { requestIdSchema, type KeraService } from '@kera-internal/core';
import { defineTool } from './tool.js';

export function deleteRequestTool(service: KeraService) {
  return defineTool(
    {
      name: 'delete_request',
      description:
        'Permanently delete one stored capture by ID. First call without confirm to preview the capture and ask the user to approve. Set confirm to true with the same ID to delete. Use clear_traffic to delete many captures.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    z.object({ id: requestIdSchema, confirm: z.boolean().default(false) }).strict(),
    ({ id, confirm }) => {
      if (confirm) {
        const result = service.deleteRequest(id);
        return result.ok ? { ok: true, id, deleted: true } : result;
      }
      const found = service.inspectRequest(id);
      if (!found.ok) return found;
      const { timestamp, method, path, responseStatus, flagged } = found.request;
      const capture = { id, timestamp, method, path, responseStatus, flagged };
      return {
        ok: true,
        id,
        capture,
        deleted: false,
        confirmationRequired: true,
        message:
          'Nothing was deleted. After user approval, call delete_request with confirm: true and the same id.',
      };
    },
  );
}
