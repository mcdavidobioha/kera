import { z } from 'zod';
import { ageInMinutesSchema } from '../../core/db/request-repository.js';
import type { KeraService } from '../../core/services/kera-service.js';
import { defineTool } from './tool.js';

export function clearTrafficTool(service: KeraService) {
  return defineTool(
    {
      name: 'clear_traffic',
      description:
        'Permanently delete stored captures. First preview the deletion scope and ask the user to approve it. Set confirm to true with the same scope to delete.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    z
      .object({
        older_than_minutes: ageInMinutesSchema.optional(),
        confirm: z.boolean().default(false),
      })
      .strict(),
    ({ older_than_minutes: minutes, confirm }) => {
      const scope = minutes === undefined ? { type: 'all' } : { type: 'older_than', minutes };
      if (!confirm) {
        return {
          ok: true,
          scope,
          confirmationRequired: true,
          deletedCount: 0,
          message:
            'No captures were deleted. After user approval, call clear_traffic with confirm: true and the same scope.',
        };
      }
      const result = service.clearTraffic(
        minutes === undefined ? {} : { olderThanMinutes: minutes },
      );
      if ('error' in result) return { ...result, scope, confirmationRequired: false };
      return { ok: true, scope, confirmationRequired: false, ...result };
    },
  );
}
