import { createInterface } from 'node:readline/promises';
import { ageFilter, CliError, jsonOption, parseCommand } from '../input.js';
import { json, write } from '../output.js';
import { openTraffic } from '../traffic.js';

export async function clear(args: string[]): Promise<void> {
  const { values } = parseCommand(args, {
    ...jsonOption,
    'older-than': { type: 'string' },
    yes: { type: 'boolean' },
  });
  const olderThanMinutes =
    values['older-than'] === undefined ? undefined : ageFilter(values['older-than']);
  if (!values.yes) {
    if (!process.stdin.isTTY) throw new CliError('Use --yes to clear captures without a terminal.');
    const scope =
      olderThanMinutes === undefined
        ? 'all captures'
        : `captures older than ${String(olderThanMinutes)} minutes`;
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const closed = new Promise<string>((resolve) => {
        prompt.once('close', () => {
          resolve('');
        });
      });
      const response = await Promise.race([prompt.question(`Delete ${scope}? [y/N] `), closed]);
      if (!/^y(?:es)?$/i.test(response.trim())) {
        write(values.json ? json({ ok: false, cancelled: true }) : 'Cancelled.');
        return;
      }
    } finally {
      prompt.close();
    }
  }
  const traffic = openTraffic();
  try {
    const result = traffic.service.clearTraffic(
      olderThanMinutes === undefined ? {} : { olderThanMinutes },
    );
    if ('error' in result) {
      if (values.json) write(json(result));
      else console.error(result.error.message);
      process.exitCode = 1;
    } else {
      write(
        values.json
          ? json({ ok: true, ...result })
          : `Deleted ${String(result.deletedCount)} capture(s).`,
      );
    }
  } finally {
    traffic.close();
  }
}
