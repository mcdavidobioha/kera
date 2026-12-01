import type { RequestInspection } from '../compression/compress-request.js';
import { forwardHeaders } from '../proxy/http-headers.js';

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

export function requestCurl(
  request: RequestInspection,
  origin: string,
): { command: string; bodyOmitted: boolean } {
  const path = request.path.startsWith('/') ? request.path : '/';
  const url = origin + path + (request.rawQuery ? `?${request.rawQuery}` : '');
  const args = ['curl --globoff --path-as-is', `--request ${shellQuote(request.method)}`];
  const headers = forwardHeaders(request.requestHeaders, [
    'host',
    'content-length',
    'content-encoding',
    'x-kera-replay-of',
  ]);
  for (let i = 0; i < headers.length; i += 2) {
    const name = headers[i];
    const value = headers[i + 1];
    if (name === undefined || value === undefined || value === '[REDACTED]') continue;
    args.push(`--header ${shellQuote(value ? `${name}: ${value}` : `${name};`)}`);
  }
  const body = request.requestBody;
  const incomplete = request.truncations.some(({ field }) => field === 'requestBody');
  const fullBody = body?.format === 'text' && !incomplete;
  if (fullBody) args.push(`--data-raw ${shellQuote(body.value)}`);
  args.push(`--url ${shellQuote(url)}`);
  return {
    command: args.join(' \\\n  '),
    bodyOmitted: !fullBody && (incomplete || request.requestBodySize > 0),
  };
}
