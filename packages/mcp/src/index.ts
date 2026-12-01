import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import packageMetadata from '../package.json' with { type: 'json' };
import { mcpHelp } from './arguments.js';
import { runMcp } from './server.js';

export { runMcp };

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
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    process.stdout.write(`${KERA_VERSION}\n`);
  } else if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${mcpHelp}\n`);
  } else {
    void runMcp(args, KERA_VERSION).catch(() => {
      console.error(
        'Kera could not run the MCP server. Check the Node.js version and installation.',
      );
      process.exitCode = 1;
    });
  }
}
