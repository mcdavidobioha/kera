import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import {
  ageInMinutesSchema,
  requestIdSchema,
  statusSchema,
  type ListRequestOptions,
} from '@kera-internal/core';

export class CliError extends Error {}

export function parseCommand<const Options extends ParseArgsOptionsConfig>(
  args: string[],
  options: Options,
  positionalCount = 0,
) {
  const parsed = parseFlags(args, options);
  if (parsed.positionals.length !== positionalCount) {
    throw new CliError('Incorrect number of arguments. See kera --help.');
  }
  return parsed;
}

function parseFlags<const Options extends ParseArgsOptionsConfig>(
  args: string[],
  options: Options,
) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch {
    throw new CliError('Invalid or missing option value. See kera --help.');
  }
}

export const jsonOption = { json: { type: 'boolean' } } as const;

export function integer(value: string, minimum: number, maximum: number, label: string): number {
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new CliError(
      `${label} must be a whole number from ${String(minimum)} to ${String(maximum)}.`,
    );
  }
  return number;
}

export function targetFromArgument(value: string): string {
  return /^\d+$/.test(value)
    ? `http://127.0.0.1:${String(integer(value, 1, 65535, 'Target port'))}`
    : value;
}

export function requestId(value: string | undefined): string {
  const id = requestIdSchema.safeParse(value);
  if (!id.success) throw new CliError('Specify a capture ID.');
  return id.data;
}

export function statusFilter(value: string): ListRequestOptions {
  if (/^[1-5]xx$/i.test(value)) return { statusFamily: Number(value[0]) };
  const status = statusSchema.safeParse(/^\d{3}$/.test(value) ? Number(value) : NaN);
  if (!status.success) throw new CliError('--status expects an HTTP status or class such as 5xx.');
  return { status: status.data };
}

export function ageFilter(value: string): number {
  const age = ageInMinutesSchema.safeParse(/^\d+$/.test(value) ? Number(value) : NaN);
  if (!age.success)
    throw new CliError('--older-than expects a nonnegative whole number of minutes.');
  return age.data;
}
