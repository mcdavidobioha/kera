import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  headerMapSchema,
  MAX_REPLAY_BYTES,
  type KeraService,
  type ReplayOptions,
} from '@kera-internal/core';
import { CliError, jsonOption, parseCommand, requestId, targetFromArgument } from '../input.js';
import { json, terminalText, write } from '../output.js';
import { openTraffic, startupConfig } from '../traffic.js';

export function replayHeaders(headers: string[]) {
  const values = new Map<string, string[]>();
  for (const header of headers) {
    const colon = header.indexOf(':');
    if (colon < 1) throw new CliError('--header expects name:value.');
    const name = header.slice(0, colon).trim().toLowerCase();
    const value = header.slice(colon + 1).trim();
    const previous = values.get(name) ?? [];
    previous.push(value);
    values.set(name, previous);
  }
  const parsed = headerMapSchema.safeParse(Object.fromEntries(values));
  if (!parsed.success) throw new CliError('Invalid replay header. Use --header name:value.');
  return parsed.data;
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

async function replayBody(value: string, limit: number): Promise<Uint8Array> {
  if (!value.startsWith('@') && isJson(value)) {
    if (Buffer.byteLength(value) > limit) throw new CliError('Replay body exceeds the byte limit.');
    return Buffer.from(value);
  }

  try {
    const file = await open(
      value.startsWith('@') ? value.slice(1) : value,
      constants.O_RDONLY | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new CliError('--body requires a regular file.');
      if (stat.size > limit) throw new CliError('Replay body exceeds the byte limit.');
      const buffer = Buffer.alloc(limit + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size > limit) throw new CliError('Replay body exceeds the byte limit.');
      return buffer.subarray(0, size);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('--body expects inline JSON or a readable file.');
  }
}

export async function replayOutcome(service: KeraService, id: string, options?: ReplayOptions) {
  const original = service.inspectRequest(id);
  const result = await service.replayRequest(id, options);
  const originalStatus = original.ok ? original.request.responseStatus : null;
  let payloadDiff;
  if (result.id) {
    try {
      payloadDiff = service.diffPayloads(id, result.id);
    } catch {
      console.error('Kera recorded the replay outcome but could not compare its payloads.');
    }
  }
  return { ...result, originalStatus, payloadDiff };
}

export function replayStatus(result: Awaited<ReturnType<typeof replayOutcome>>): string {
  const status = `${String(result.originalStatus ?? 'no response')} → ${String(result.responseStatus ?? 'no response')}`;
  return [
    result.ok
      ? `Replayed ${terminalText(result.id)}: ${status} (${String(result.durationMs)}ms)`
      : `${result.error.message} (${status})`,
    ...(result.warnings ?? []).map((warning) => `${warning.code}: ${warning.message}`),
  ].join(' ');
}

export async function replay(args: string[]): Promise<void> {
  const { values, positionals } = parseCommand(
    args,
    {
      ...jsonOption,
      target: { type: 'string' },
      body: { type: 'string' },
      header: { type: 'string', multiple: true },
    },
    1,
  );
  const id = requestId(positionals[0]);
  const target = values.target ?? process.env.KERA_TARGET_URL;
  if (!target) throw new CliError('Replay requires --target <port-or-url> or KERA_TARGET_URL.');
  const config = await startupConfig({ targetUrl: targetFromArgument(target), tunnel: false });
  const options: ReplayOptions = {};
  if (values.header !== undefined) options.overrideHeaders = replayHeaders(values.header);
  if (values.body !== undefined) {
    options.overrideBody = await replayBody(
      values.body,
      Math.min(MAX_REPLAY_BYTES, config.maxBodyBytes),
    );
  }
  const traffic = openTraffic(config);
  try {
    const result = await replayOutcome(traffic.service, id, options);
    if (values.json) write(json(result));
    else {
      write(replayStatus(result));
      if (result.payloadDiff?.ok) write(json(result.payloadDiff, true));
      else if (result.payloadDiff)
        write(`Payload diff unavailable: ${result.payloadDiff.error.message}`);
    }
    if (!result.ok) process.exitCode = 1;
  } finally {
    traffic.close();
  }
}
