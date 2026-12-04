import { z } from 'zod';
import type { KeraService } from '@kera-internal/core';
import { defineTool } from './tool.js';

export function getTunnelUrlTool(service: KeraService) {
  return defineTool(
    {
      name: 'get_tunnel_url',
      description: 'Get the public HTTPS URL for the current opt-in Cloudflare Quick Tunnel.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    z.object({}).strict(),
    () => {
      const status = service.getTunnelStatus();
      switch (status.state) {
        case 'active':
          return {
            ok: true,
            enabled: true,
            url: status.url,
            provider: status.provider,
            targetUrl: status.targetUrl,
          };
        case 'disabled':
          return {
            ok: true,
            enabled: false,
            message:
              'Public tunneling is disabled. Restart Kera with --tunnel or KERA_TUNNEL=true to enable it.',
          };
        case 'starting':
          return {
            ok: true,
            enabled: false,
            message: 'Cloudflare Quick Tunnel is starting. Call get_tunnel_url again shortly.',
          };
        case 'failed':
          return { ok: true, enabled: false, message: status.message };
      }
    },
  );
}
