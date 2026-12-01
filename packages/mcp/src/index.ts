import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import packageMetadata from '../package.json' with { type: 'json' };

export {
  loadConfig,
  openDatabase,
  RequestRepository,
  startProxyServer,
  KeraService,
  type BodyPreview,
  type InspectionTruncation,
  type RequestInspection,
  type KeraConfig,
  type RedactionPolicy,
  type RequestRecord,
  type RequestSummary,
  type ListRequestOptions,
  type ReplayOptions,
  type ReplayResult,
  type PayloadDiffResult,
  type ClearTrafficResult,
  type InspectRequestResult,
  type RequestListItem,
} from '@kera-internal/core';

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
  void import('./server.js')
    .then(({ runMcp }) => runMcp(process.argv.slice(2), KERA_VERSION))
    .catch(() => {
      console.error(
        'Kera could not run the MCP server. Check the Node.js version and installation.',
      );
      process.exitCode = 1;
    });
}
