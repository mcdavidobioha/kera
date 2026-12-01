import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import packageMetadata from '../package.json' with { type: 'json' };

export { loadConfig, type KeraConfig, type RedactionPolicy } from './config/config.js';
export {
  type BodyPreview,
  type InspectionTruncation,
  type RequestInspection,
} from './core/compression/compress-request.js';
export { openDatabase } from './core/db/database.js';
export { type RequestRecord, type RequestSummary } from './core/db/request-record.js';
export { RequestRepository, type ListRequestOptions } from './core/db/request-repository.js';
export { startProxyServer } from './core/proxy/proxy-server.js';
export { type ReplayOptions, type ReplayResult } from './core/replay/replay-service.js';
export { type PayloadDiffResult } from './core/services/diff-payloads.js';
export {
  KeraService,
  type ClearTrafficResult,
  type InspectRequestResult,
  type RequestListItem,
} from './core/services/kera-service.js';

export const KERA_VERSION = packageMetadata.version;

export function getFoundationStatus(): { name: string; version: string; phase: number } {
  return {
    name: 'Kera',
    version: KERA_VERSION,
    phase: 1,
  };
}

function isEntrypoint(): boolean {
  const commandPath = process.argv[1];
  if (!commandPath) return false;
  try {
    return realpathSync(commandPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // The importing program does not need a real file on disk.
    return false;
  }
}

if (isEntrypoint()) {
  void import('./mcp/server.js')
    .then(({ runMcp }) => runMcp(process.argv.slice(2), KERA_VERSION))
    .catch(() => {
      console.error(
        'Kera could not run the MCP server. Check the Node.js version and installation.',
      );
      process.exitCode = 1;
    });
}
