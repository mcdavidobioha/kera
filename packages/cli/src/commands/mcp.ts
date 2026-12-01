import { KERA_VERSION, runMcp } from 'kera-mcp';

export async function mcp(args: string[]): Promise<void> {
  await runMcp(args, KERA_VERSION);
}
