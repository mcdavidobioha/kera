import { type RequestListItem } from '@kera-internal/core';

export function json(value: unknown, pretty = false): string {
  return JSON.stringify(value, null, pretty ? 2 : undefined).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

export function write(text: string): void {
  process.stdout.write(`${text}\n`);
}

function color(text: string, code: number, enabled: boolean): string {
  return enabled ? `\x1b[${String(code)}m${text}\x1b[0m` : text;
}

export function terminalText(text: string, limit = 100): string {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '?').slice(0, limit);
}

function idWidth(width: number): number {
  return Math.max(8, Math.min(36, width - 66));
}

export function row(item: RequestListItem, colored: boolean, width = 180): string {
  const date = new Date(item.timestamp);
  const time = Number.isNaN(date.getTime()) ? '--:--:--' : date.toISOString().slice(11, 19);
  const status = item.responseStatus;
  const badge = (status === null ? 'ERR' : String(status)).padStart(3);
  const statusColor =
    item.hasError || status === null || status >= 500
      ? 31
      : status >= 400
        ? 33
        : status >= 300
          ? 36
          : 32;
  const duration = (item.durationMs === null ? '—' : `${String(item.durationMs)}ms`).slice(0, 7);
  const provider = terminalText(item.provider ?? '—', 13).padEnd(13);
  const method = terminalText(item.method, 7).padEnd(7);
  const replay = item.replayedFromId === null ? '' : ' ↻';
  const id = terminalText(item.id, idWidth(width)).padEnd(idWidth(width));
  const pathLimit = Math.max(0, width - 45 - id.length - replay.length);
  return `${time} ${method} ${color(badge, statusColor, colored)} ${duration.padStart(7)} ${color(provider, 35, colored)} ${id}${replay} ${terminalText(item.path, pathLimit)}`;
}

export function tableHeader(width = 180): string {
  return `TIME UTC METHOD  STS    TIME PROVIDER      ${'ID'.padEnd(idWidth(width))} PATH`;
}

export function useColor(): boolean {
  return process.stdout.isTTY && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
}
