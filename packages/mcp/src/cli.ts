import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { KERA_VERSION, runMcp } from './index.js';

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
  void runMcp(process.argv.slice(2), KERA_VERSION).catch(() => {
    console.error('Kera could not run the MCP server. Check the Node.js version and installation.');
    process.exitCode = 1;
  });
}
