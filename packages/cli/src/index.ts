import packageMetadata from '../package.json' with { type: 'json' };
import { clear } from './commands/clear.js';
import { inspect } from './commands/inspect.js';
import { listen, tui } from './commands/listen.js';
import { replay } from './commands/replay.js';
import { restart } from './commands/restart.js';
import { requests } from './commands/requests.js';
import { status } from './commands/status.js';
import { stop } from './commands/stop.js';
import { ui } from './commands/ui.js';
import { update } from './commands/update.js';
import { CliError } from './input.js';
import { json, write } from './output.js';

const commands = new Map<string, (args: string[]) => void | Promise<void>>([
  ['listen', (args) => listen(args, packageMetadata.version)],
  ['tui', tui],
  ['ui', (args) => ui(args, packageMetadata.version)],
  [
    'mcp',
    async (args) => {
      const { KERA_VERSION, runMcp } = await import('kera-mcp');
      await runMcp(args, KERA_VERSION);
    },
  ],
  ['requests', requests],
  ['inspect', inspect],
  ['replay', replay],
  ['clear', clear],
  ['status', status],
  ['stop', stop],
  ['restart', restart],
  ['update', (args) => update(args, packageMetadata.version)],
]);

const help = `Usage: kera <command> [options]

  listen <port-or-url>  [--port 4000] [--host 127.0.0.1] [--tunnel] [--no-dashboard] [--ui-port 4040] [--no-open] [--json]
  tui                   [--target <port-or-url>] [--json]
  ui                    [--port 4040] [--target <port-or-url>] [--no-open]
  mcp                   --target <url> [--port 4000] [--host 127.0.0.1] [--tunnel] [--data-dir <path>] [--max-requests <n>] [--max-body-bytes <n>] [--log-level <level>]
  requests              [--limit 20] [--status <code|5xx>] [--provider <name>] [--path <substring>] [--json]
  inspect <id>          [--raw] [--json]
  replay <id>           [--target <port-or-url>] [--body <json-or-file>] [--header <name:value>] [--json]
  clear                 [--older-than <minutes>] [--yes] [--json]
  status                [--json]
  stop                  [--port <number>] [--pid <number>] [--all] [--json]
  restart               [--port <number>] [--pid <number>] [--all] [--json]
  update                [--check] [--yes]

  -h, --help            Show this help
  -v, --version         Show the CLI version

Replay uses --target or KERA_TARGET_URL. Both the CLI and MCP use ~/.kera/traffic.db by default.`;

function isHelp(value: string | undefined): boolean {
  return value === '-h' || value === '--help';
}

async function main([command, ...args]: string[]): Promise<void> {
  const machine = args.includes('--json');
  const helpArgs = args.filter((arg) => arg !== '--json');
  if (
    command === undefined ||
    isHelp(command) ||
    (commands.has(command) && helpArgs.length === 1 && isHelp(helpArgs[0]))
  ) {
    write(machine ? json({ help }) : help);
    return;
  }
  if (command === '-v' || command === '--version') {
    write(machine ? json({ version: packageMetadata.version }) : packageMetadata.version);
    return;
  }
  const run = commands.get(command);
  if (!run) throw new CliError('Unknown command. See kera --help.');
  await run(args);
}

const args = process.argv.slice(2);
void main(args).catch((error: unknown) => {
  if (args[0] === 'mcp') {
    console.error('Kera could not run the MCP server. Check the Node.js version and installation.');
    process.exitCode = 1;
    return;
  }
  const message =
    error instanceof CliError
      ? error.message
      : 'Kera could not complete the command. Check the local database and configuration.';
  if (args.includes('--json')) write(json({ ok: false, error: { message } }));
  else console.error(message);
  process.exitCode = 1;
});
