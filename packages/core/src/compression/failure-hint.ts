import { isSensitiveJsonKey, redactDiagnostic } from '../redaction/redact.js';

export interface FailureHint {
  errorLine: string;
  possibleCausePaths: string[];
  reason: 'null-access' | 'key-named-in-error' | null;
}

export interface FailureHintInput {
  responseStatus: number | null;
  errorMessage: string | null;
  responseText: string | null;
  responseJson: unknown;
  requestJson: unknown;
}

const MAX_ERROR_LINE = 200;
const MAX_PATHS = 5;
const MAX_NODES = 10_000;
const MAX_DEPTH = 64;
const REDACTED = '[REDACTED]';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function jsonErrorText(json: unknown): string | null {
  if (!isRecord(json)) return null;
  const nested = isRecord(json.error) ? json.error.message : undefined;
  for (const candidate of [json.error, json.message, nested, json.detail, json.title]) {
    const text = nonEmptyString(candidate);
    if (text) return text;
  }
  return null;
}

function errorLine(input: FailureHintInput): string | null {
  const text =
    input.responseStatus === null
      ? input.errorMessage
      : (jsonErrorText(input.responseJson) ??
        input.responseText?.split('\n').find((line) => line.trim() !== '') ??
        null);
  const collapsed = text?.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_LINE);
  return collapsed ? redactDiagnostic(collapsed) : null;
}

function errorTokens(line: string): Set<string> {
  const tokens = new Set<string>();
  for (const [, token] of line.matchAll(/['"`]([A-Za-z_$][\w$-]{0,63})['"`]/g)) {
    if (token) tokens.add(token);
  }
  for (const [, token] of line.matchAll(/\breading\s+([A-Za-z_$][\w$]*)/g)) {
    if (token) tokens.add(token);
  }
  return tokens;
}

function pointerSegment(key: string | number): string {
  return String(key).replaceAll('~', '~0').replaceAll('/', '~1');
}

interface Candidates {
  nulls: string[];
  named: string[];
}

function walkRequest(root: unknown, tokens: Set<string>): Candidates {
  const found: Candidates = { nulls: [], named: [] };
  let visited = 0;
  const visit = (value: unknown, pointer: string, key: string | null, depth: number): void => {
    if (visited >= MAX_NODES || depth > MAX_DEPTH) return;
    visited += 1;
    if (pointer !== '') {
      if ((key !== null && isSensitiveJsonKey(key)) || value === REDACTED) return;
      if (value === null) found.nulls.push(pointer);
      if (key !== null && tokens.has(key)) found.named.push(pointer);
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        visit(item, `${pointer}/${String(index)}`, null, depth + 1);
      });
    } else if (isRecord(value)) {
      for (const [name, child] of Object.entries(value)) {
        visit(child, `${pointer}/${pointerSegment(name)}`, name, depth + 1);
      }
    }
  };
  visit(root, '', null, 0);
  return found;
}

export function failureHint(input: FailureHintInput): FailureHint | null {
  const failed =
    input.responseStatus === null ? input.errorMessage !== null : input.responseStatus >= 400;
  if (!failed) return null;
  const line = errorLine(input);
  if (!line) return null;

  const { nulls, named } = walkRequest(input.requestJson, errorTokens(line));
  const readsNull = /\bof (?:null|undefined)\b/i.test(line);
  const ranked = [
    ...(readsNull ? nulls.map((path) => ({ path, reason: 'null-access' as const })) : []),
    ...named.map((path) => ({ path, reason: 'key-named-in-error' as const })),
  ];
  const seen = new Set<string>();
  const kept = ranked
    .filter(({ path }) => (seen.has(path) ? false : (seen.add(path), true)))
    .slice(0, MAX_PATHS);
  return {
    errorLine: line,
    possibleCausePaths: kept.map(({ path }) => path),
    reason: kept[0]?.reason ?? null,
  };
}
