import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, get, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import {
  closeProxy,
  KeraService,
  loadConfig,
  openDatabase,
  RequestRepository,
  startProxyServer,
} from '@kera-internal/core';
import { EventSource } from 'eventsource';
import { Window, type HTMLButtonElement, type HTMLElement } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { TunnelStatus } from '../../core/src/tunnel/tunnel-provider.js';
import { requestRecord } from '../../../tests/fixtures/request-record.js';
import { startDashboard, type DashboardContext } from '../src/index.js';

const host = '127.0.0.1';
const cleanup: (() => void | Promise<void>)[] = [];
const signedBody =
  '{ "type": "invoice.created", "token": "fixture-body-secret", "amount": 10, "old": true }\n';
const upstreamBody = '{"receipt":"upstream-only"}';

afterEach(async () => {
  try {
    for (const close of cleanup.splice(0).reverse()) await close();
  } finally {
    vi.useRealTimers();
  }
});

async function localServer(handler?: RequestListener) {
  const server = createServer(handler).listen(0, host);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a local TCP port.');
  return {
    port: address.port,
    url: `http://${host}:${String(address.port)}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

async function setup({
  target,
  raw,
  self = false,
  tunnel,
  context,
}: {
  target?: string;
  raw?: boolean;
  self?: boolean;
  tunnel?: { getStatus(): TunnelStatus };
  context?: DashboardContext;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kera-dashboard-test-'));
  cleanup.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const db = openDatabase(dir);
  cleanup.push(() => {
    db.close();
  });
  const repository = new RequestRepository(db, 1000);
  repository.insert(
    requestRecord({
      id: 'signed',
      provider: 'stripe',
      eventType: 'invoice.created',
      path: '/webhooks/stripe',
      responseStatus: 503,
      rawQuery: 'token=fixture-query-secret&region=eu',
      requestHeaders: {
        authorization: 'fixture-header-secret',
        'stripe-signature': 'fixture-signature',
        'content-type': 'application/json',
        'accept-language': 'en',
      },
      requestBody: Buffer.from(signedBody),
      requestBodySize: Buffer.byteLength(signedBody),
      responseHeaders: {
        'content-type': 'application/json',
        'set-cookie': ['fixture-cookie-a', 'fixture-cookie-b'],
      },
      responseBody: Buffer.from(upstreamBody),
      responseBodySize: Buffer.byteLength(upstreamBody),
    }),
  );
  const socket = await localServer();
  await socket.close();
  const service = new KeraService(
    repository,
    {
      redactionPolicy: raw ? 'allow-unredacted-raw' : 'redact',
      ...(target || self
        ? {
            targetUrl: self ? socket.url : target,
            listenHost: host,
            listenPort: 4000,
            maxBodyBytes: 4096,
          }
        : {}),
    },
    tunnel,
  );
  const dashboard = await startDashboard(service, {
    port: socket.port,
    ...(context ? { context } : {}),
  });
  cleanup.push(() => dashboard.close());
  return { ...dashboard, dir, repository };
}

function mutation(
  origin: string,
  method: string,
  body: unknown = {},
  headers: Record<string, string> = {},
) {
  return {
    method,
    headers: { Origin: origin, 'X-Kera-UI': '1', 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

async function subscribe(url: string) {
  const response = await fetch(`${url}/api/events`, { signal: AbortSignal.timeout(8_000) });
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('Expected a live event stream.');
  cleanup.push(() => reader.cancel());
  let buffer = '';
  return async () => {
    while (!buffer.includes('\n\n')) {
      const next = await reader.read();
      if (next.done) throw new Error('Event stream closed unexpectedly.');
      buffer += next.value;
    }
    const end = buffer.indexOf('\n\n');
    const event = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    return event;
  };
}

async function openDashboard(url: string) {
  const window = new Window({
    url,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  });
  const streams: EventSource[] = [];
  Object.defineProperty(window, 'EventSource', {
    value: class extends EventSource {
      constructor(path: string) {
        super(new URL(path, url));
        streams.push(this);
      }
    },
  });
  cleanup.push(async () => {
    for (const stream of streams) stream.close();
    await window.happyDOM.close();
  });
  const { document } = window;
  const errors: string[] = [];
  window.addEventListener('error', (event) => {
    errors.push(event instanceof window.ErrorEvent ? event.message : event.type);
  });
  document.write(await (await fetch(url)).text());
  await window.happyDOM.waitUntilComplete();
  expect(errors).toEqual([]);
  expect(document.getElementById('list-error')?.textContent).toBe('');
  await expect.poll(() => document.querySelector('#connection span')?.textContent).toBe('Live');
  return {
    document,
    clipboard: window.navigator.clipboard,
    button: (selector: string) => document.querySelector<HTMLButtonElement>(selector),
  };
}

it('shows distinct request and upstream bodies in the inspector and copies only the request payload', async () => {
  const { url } = await setup();
  const detail = await fetch(`${url}/api/requests/signed`);
  const requestBody = { type: 'invoice.created', token: '[REDACTED]', amount: 10, old: true };
  expect(detail.status).toBe(200);
  expect(await detail.json()).toMatchObject({
    ok: true,
    request: {
      requestBody: { format: 'json', value: requestBody },
      responseBody: { format: 'json', value: { receipt: 'upstream-only' } },
      responseStatus: 503,
    },
  });

  const { document, clipboard, button } = await openDashboard(url);
  await expect.poll(() => button('#requests button')?.textContent).toBe('/webhooks/stripe');
  button('#requests button')?.click();
  await expect
    .poll(() => document.getElementById('inspect-title')?.textContent)
    .toBe('POST /webhooks/stripe');

  const payloadTab = button('#tab-body');
  expect(payloadTab?.textContent.trim()).toBe('Payload');
  payloadTab?.click();
  const panel = document.getElementById('inspect-content');
  const payload = JSON.stringify(requestBody, null, 2);
  expect(panel?.querySelector('pre')?.textContent).toBe(payload);
  const copyPayload = panel?.querySelector('button');
  expect(copyPayload?.textContent).toBe('Copy payload');
  copyPayload?.click();
  await expect.poll(() => clipboard.readText()).toBe(payload);

  const responseTab = button('#tab-response');
  expect(responseTab?.textContent.trim()).toBe('Response');
  responseTab?.click();
  expect(panel?.textContent).toContain('503');
  expect(panel?.querySelector('pre')?.textContent).toBe(
    JSON.stringify({ receipt: 'upstream-only' }, null, 2),
  );
  expect(
    Array.from(panel?.querySelectorAll('button') ?? [], ({ textContent }) => textContent),
  ).toEqual(['Copy headers', 'Copy response body']);
  button('#copy-curl')?.click();
  await expect
    .poll(() => clipboard.readText())
    .toContain(`--data-raw '${JSON.stringify(requestBody)}'`);
  expect(await clipboard.readText()).not.toContain('upstream-only');
});

it('renders redacted JSON from a gzipped response in the Response tab', async () => {
  const { url, repository } = await setup();
  const gzip = gzipSync('{ "ok": true, "token": "secret_123" }');
  repository.insert(
    requestRecord({
      id: 'gzip',
      timestamp: Date.now(),
      path: '/compressed',
      responseHeaders: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      responseBody: gzip,
      responseBodySize: gzip.length,
    }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#requests button')?.textContent).toBe('/compressed');
  button('#requests button')?.click();
  await expect
    .poll(() => document.getElementById('inspect-title')?.textContent)
    .toBe('POST /compressed');
  button('#tab-response')?.click();
  expect(document.querySelector('#inspect-content pre')?.textContent).toBe(
    JSON.stringify({ ok: true, token: '[REDACTED]' }, null, 2),
  );
});

it('refreshes the live list for local captures, replays and external writes, and respects Pause', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const upstream = await localServer((_request, response) => response.writeHead(201).end());
  cleanup.push(() => upstream.close());
  const { url, dir, repository } = await setup({ target: upstream.url });
  const proxyPort = await localServer();
  await proxyPort.close();
  const config = await loadConfig(
    {
      targetUrl: upstream.url,
      listenPort: proxyPort.port,
      dataDir: dir,
    },
    {},
  );
  const proxy = await startProxyServer(config, repository);
  cleanup.push(() => closeProxy(proxy));

  const { document, button } = await openDashboard(url);
  const paths = () =>
    [...document.querySelectorAll('#requests .path button')].map((button) => button.textContent);
  await expect.poll(paths).toEqual(['/webhooks/stripe']);
  const capture = await fetch(`${proxyPort.url}/local-capture`);
  expect(capture.status).toBe(201);
  await capture.arrayBuffer();
  await expect.poll(paths).toEqual(['/local-capture', '/webhooks/stripe']);

  const replay = await fetch(`${url}/api/requests/signed/replay`, mutation(url, 'POST'));
  expect(replay.status).toBe(200);
  await replay.arrayBuffer();
  await expect.poll(paths).toEqual(['/webhooks/stripe', '/local-capture', '/webhooks/stripe']);
  expect(document.querySelector('#requests tr:first-child .replay')?.textContent).toContain(
    'signed',
  );

  await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `
      import { openDatabase, RequestRepository } from '@kera-internal/core';
      const db = openDatabase(process.argv[1]);
      try {
        new RequestRepository(db, 1000).insert(JSON.parse(process.argv[2]));
      } finally {
        db.close();
      }
    `,
      dir,
      JSON.stringify(
        requestRecord({
          id: 'external',
          path: '/external-capture',
          timestamp: Date.now(),
        }),
      ),
    ],
    { cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 10_000 },
  );
  expect(paths()).toEqual(['/webhooks/stripe', '/local-capture', '/webhooks/stripe']);
  vi.advanceTimersByTime(1000);
  const livePaths = ['/external-capture', '/webhooks/stripe', '/local-capture', '/webhooks/stripe'];
  await expect.poll(paths).toEqual(livePaths);

  button('#pause')?.click();
  repository.insert(
    requestRecord({
      id: 'queued',
      path: '/paused-capture',
      timestamp: Date.now(),
    }),
  );
  const queue = document.querySelector<HTMLElement>('#queue');
  await expect.poll(() => queue?.textContent).toBe('1 queued');
  expect(queue?.hidden).toBe(false);
  expect(paths()).toEqual(livePaths);
  button('#pause')?.click();
  await expect.poll(paths).toEqual(['/paused-capture', ...livePaths]);
  expect(queue?.hidden).toBe(true);
}, 15_000);

it('serves local assets and filters by search, status class, provider, path and limit', async () => {
  const { url, repository } = await setup();
  repository.insert(requestRecord({ id: 'success', path: '/health', timestamp: Date.now() }));
  const page = await fetch(url);
  expect(await page.text()).toContain('Request stream');
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  for (const asset of [
    'app.js',
    'inspector.js',
    'diff.js',
    'stream.js',
    'shared.js',
    'style.css',
    'providers.js',
    'kera-icon-dark.svg',
    'kera-icon-light.svg',
  ]) {
    const response = await fetch(`${url}/${asset}`);
    expect(response.status).toBe(200);
    await response.arrayBuffer();
  }
  const requests = await fetch(
    `${url}/api/requests?search=INVOICE&status=5xx&provider=stripe&path=webhooks&limit=1`,
  );
  expect(await requests.json()).toMatchObject({
    replayEnabled: false,
    requests: [{ id: 'signed', responseStatus: 503, provider: 'stripe' }],
  });
  const exactStatus = await fetch(`${url}/api/requests?status=200`);
  expect(await exactStatus.json()).toMatchObject({ requests: [{ id: 'success' }] });
  for (const query of ['limit=0', 'limit=1&limit=2', 'status=no', 'provider=']) {
    expect((await fetch(`${url}/api/requests?${query}`)).status).toBe(400);
  }
});

it('returns total and pages older captures through before_timestamp and before_id', async () => {
  const { url, repository } = await setup();
  for (const [id, timestamp] of [
    ['older', 1000],
    ['middle', 2000],
    ['newest', 3000],
  ] as const) {
    repository.insert(requestRecord({ id, timestamp }));
  }
  const first = (await (await fetch(`${url}/api/requests?limit=2`)).json()) as {
    requests: { id: string; timestamp: number }[];
    total: number;
  };
  expect(first.total).toBe(4);
  expect(first.requests.map(({ id }) => id)).toEqual(['signed', 'newest']);
  const second = (await (
    await fetch(`${url}/api/requests?limit=2&before_timestamp=3000&before_id=newest`)
  ).json()) as { requests: { id: string }[]; total: number };
  expect(second.requests.map(({ id }) => id)).toEqual(['middle', 'older']);
  expect(second.total).toBe(4);
  for (const query of ['before_id=x', 'before_timestamp=1000', 'before_timestamp=-1&before_id=x']) {
    const response = await fetch(`${url}/api/requests?${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  }
});

it('serves bundled fonts and the icon module', async () => {
  const { url } = await setup();
  const font = await fetch(`${url}/fonts/dm-sans-latin-variable.woff2`);
  expect(font.status).toBe(200);
  expect(font.headers.get('content-type')).toBe('font/woff2');
  expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(0);
  for (const file of ['ibm-plex-mono-latin-400.woff2', 'ibm-plex-mono-latin-500.woff2']) {
    const response = await fetch(`${url}/fonts/${file}`);
    expect(response.status).toBe(200);
    await response.arrayBuffer();
  }
  const icons = await fetch(`${url}/icons.js`);
  expect(icons.status).toBe(200);
  expect(icons.headers.get('content-type')).toContain('text/javascript');
  expect(await icons.text()).toContain('export function icon');
  const license = await fetch(`${url}/fonts/OFL-DM-Sans.txt`);
  expect(license.status).toBe(404);
  await license.arrayBuffer();
  const page = await fetch(url);
  expect(page.headers.get('content-security-policy')).toContain("font-src 'self'");
  await page.arrayBuffer();
});

it('cycles the theme light → dark → system and remembers it', async () => {
  const { url } = await setup();
  const { document, button } = await openDashboard(url);
  const storage = document.defaultView?.localStorage;
  const toggle = button('#theme-toggle');
  const themeColor = () =>
    document.querySelector('meta[name=theme-color]')?.getAttribute('content');
  expect(toggle?.getAttribute('aria-label')).toBe('Theme: System. Switch to Light');
  expect(storage?.getItem('kera-theme')).toBeNull();

  toggle?.click();
  expect(document.documentElement.dataset.theme).toBe('light');
  expect(toggle?.getAttribute('aria-label')).toBe('Theme: Light. Switch to Dark');
  expect(storage?.getItem('kera-theme')).toBe('light');
  expect(themeColor()).toBe('#f6f5f1');

  toggle?.click();
  expect(document.documentElement.dataset.theme).toBe('dark');
  expect(toggle?.getAttribute('aria-label')).toBe('Theme: Dark. Switch to System');
  expect(storage?.getItem('kera-theme')).toBe('dark');
  expect(themeColor()).toBe('#151412');

  toggle?.click();
  expect(toggle?.getAttribute('aria-label')).toBe('Theme: System. Switch to Light');
  expect(storage?.getItem('kera-theme')).toBeNull();
  expect(toggle?.querySelector('svg')).not.toBeNull();
});

function readyData(event: string): unknown {
  const line = event.split('\n').find((entry) => entry.startsWith('data: '));
  return JSON.parse(line?.slice('data: '.length) ?? 'null');
}

it('sends version, addresses, data dir and retention in the ready event', async () => {
  const context: DashboardContext = {
    version: '9.9.9',
    proxyAddress: '127.0.0.1:4100',
    targetUrl: 'http://127.0.0.1:3000',
    dataDir: '~/.kera',
    maxStoredRequests: 500,
  };
  const { url } = await setup({ context });
  const nextEvent = await subscribe(url);
  const ready = await nextEvent();
  expect(ready).toContain('event: ready');
  expect(readyData(ready)).toEqual({ tunnelUrl: null, ...context });
});

it('falls back to a neutral context in the ready event when none is given', async () => {
  const { url } = await setup();
  const ready = await (await subscribe(url))();
  expect(readyData(ready)).toEqual({
    tunnelUrl: null,
    version: '0.0.0-dev',
    proxyAddress: null,
    targetUrl: null,
    dataDir: '',
    maxStoredRequests: 1000,
  });
});

const headerContext: DashboardContext = {
  version: '1.2.3',
  proxyAddress: '127.0.0.1:4100',
  targetUrl: 'http://127.0.0.1:3000',
  dataDir: '~/.kera',
  maxStoredRequests: 500,
};

it('shows the address pill, footer version and links from the ready event', async () => {
  const { url } = await setup({ context: headerContext });
  const { document } = await openDashboard(url);
  const pill = document.querySelector<HTMLElement>('#address-pill');
  await expect.poll(() => pill?.getAttribute('data-reach')).toBe('local');
  expect(pill?.hidden).toBe(false);
  expect(pill?.textContent).toContain('Local only');
  expect(pill?.textContent).toContain('http://127.0.0.1:4100');
  expect(pill?.textContent).toContain('→ your app :3000');
  expect(pill?.querySelector('[title]')?.getAttribute('title')).toBe(
    'Only this computer can reach this address',
  );
  expect(pill?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy local address');
  const footer = document.querySelector('footer.site-footer');
  expect(footer?.textContent).toContain('Kera v1.2.3 · MIT License');
  expect(footer?.textContent).toContain('Runs on your machine. No accounts, no telemetry.');
  expect(
    Array.from(footer?.querySelectorAll('a') ?? [], (link) => [link.textContent.trim(), link.href]),
  ).toEqual([
    ['Docs', 'https://github.com/mcdavidobioha/kera#readme'],
    ['Report an issue', 'https://github.com/mcdavidobioha/kera/issues'],
    ['Star Kera on GitHub', 'https://github.com/mcdavidobioha/kera'],
  ]);
});

it('hides the pill without proxy or target, and shows Your app with only a target', async () => {
  const bare = await setup();
  const first = await openDashboard(bare.url);
  const pill = first.document.querySelector<HTMLElement>('#address-pill');
  await expect
    .poll(() => first.document.querySelector('footer.site-footer')?.textContent)
    .toContain('Kera');
  expect(pill?.hidden).toBe(true);

  const targetOnly = await setup({
    context: { ...headerContext, proxyAddress: null, version: '1.2.3' },
  });
  const second = await openDashboard(targetOnly.url);
  const appPill = second.document.querySelector<HTMLElement>('#address-pill');
  await expect.poll(() => appPill?.getAttribute('data-reach')).toBe('app-only');
  expect(appPill?.hidden).toBe(false);
  expect(appPill?.textContent).toContain('Your app');
  expect(appPill?.textContent).toContain('http://127.0.0.1:3000');
});

it('switches the pill from the local address to the public URL when a tunnel becomes active', async () => {
  let status: TunnelStatus = { state: 'idle' };
  const { url } = await setup({
    target: 'http://127.0.0.1:3000',
    context: headerContext,
    tunnel: { getStatus: () => status },
  });
  const { document, button } = await openDashboard(url);
  const pill = document.querySelector<HTMLElement>('#address-pill');
  await expect.poll(() => pill?.getAttribute('data-reach')).toBe('local');
  status = { state: 'active', url: 'https://fixture.trycloudflare.com' };
  await expect.poll(() => pill?.getAttribute('data-reach')).toBe('public');
  expect(pill?.textContent).toContain('Public');
  expect(pill?.textContent).toContain('https://fixture.trycloudflare.com');
  expect(pill?.textContent).not.toContain('127.0.0.1');
  expect(pill?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy public URL');
  button('#session-button')?.click();
  const panel = document.querySelector<HTMLElement>('#session-panel');
  expect(panel?.textContent).toContain('Local address');
  expect(panel?.textContent).toContain('http://127.0.0.1:4100');
  expect(panel?.textContent).toContain('For curl and tools on this machine');
});

it('opens the Session panel with stored count and clears traffic after confirmation', async () => {
  const { url } = await setup({ context: headerContext });
  const { document, button } = await openDashboard(url);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const confirm = vi.fn(() => true);
  Object.defineProperty(window, 'confirm', { value: confirm });
  // happy-dom sends no Origin header, which the dashboard's same-origin check requires.
  Object.defineProperty(window, 'fetch', {
    value: (input: string, init: RequestInit = {}) =>
      fetch(new URL(input, url), {
        ...(init.method === undefined ? {} : { method: init.method }),
        ...(init.body === undefined ? {} : { body: init.body }),
        headers: { ...(init.headers as Record<string, string>), Origin: url },
      }),
  });
  const session = button('#session-button');
  const panel = document.querySelector<HTMLElement>('#session-panel');
  expect(panel?.hidden).toBe(true);
  expect(session?.getAttribute('aria-expanded')).toBe('false');
  await expect.poll(() => button('#requests button')?.textContent).toBe('/webhooks/stripe');
  session?.click();
  expect(panel?.hidden).toBe(false);
  expect(session?.getAttribute('aria-expanded')).toBe('true');
  expect(panel?.querySelector('h2')?.textContent).toBe('Stored traffic');
  expect(panel?.textContent).toContain('1 of 500 kept · ~/.kera');
  expect(panel?.textContent).toContain(
    'Kera keeps the newest 500 requests. Change it with --max-requests.',
  );
  expect(panel?.textContent).not.toContain('Local address');

  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(panel?.hidden).toBe(true);
  expect(document.activeElement).toBe(session);

  session?.click();
  const clear = Array.from(panel?.querySelectorAll('button') ?? []).find(
    ({ textContent }) => textContent.trim() === 'Clear traffic…',
  );
  clear?.click();
  expect(confirm).toHaveBeenCalledOnce();
  await expect.poll(() => button('#requests button')).toBeNull();
}, 15_000);

it('searches redacted request bodies before limiting results and filters linked replays', async () => {
  const { url, repository } = await setup({ raw: true });
  repository.insert(
    requestRecord({
      id: 'linked',
      replayedFromId: 'signed',
      responseStatus: 200,
      timestamp: Date.now(),
    }),
  );
  expect(await (await fetch(`${url}/api/requests?search=AMOUNT&limit=1`)).json()).toMatchObject({
    requests: [{ id: 'signed' }],
  });
  expect(
    await (await fetch(`${url}/api/requests?search=fixture-body-secret`)).json(),
  ).toMatchObject({
    requests: [],
  });
  expect(await (await fetch(`${url}/api/requests?replays=true&status=2xx`)).json()).toMatchObject({
    requests: [{ id: 'linked' }],
  });
});

it('exports a shell-quoted redacted curl command and keeps @-prefixed payloads literal', async () => {
  const { url, repository } = await setup({ raw: true, target: 'http://127.0.0.1:3000' });
  const signed = await fetch(`${url}/api/requests/signed/curl`);
  expect(signed.status).toBe(200);
  const exported = await signed.text();
  expect(exported).not.toContain('fixture-');
  const curlResult = z.object({ command: z.string(), bodyOmitted: z.boolean() });
  const signedCurl = curlResult.parse(JSON.parse(exported));
  expect(signedCurl.command).toContain(
    'http://127.0.0.1:3000/webhooks/stripe?token=%5BREDACTED%5D',
  );
  expect(signedCurl.bodyOmitted).toBe(false);
  const literal = "@file'$(literal)";
  repository.insert(
    requestRecord({
      id: 'literal',
      requestHeaders: { 'content-type': 'text/plain', host: 'example.test', 'x-kera-hop': '1' },
      requestBody: Buffer.from(literal),
      requestBodySize: Buffer.byteLength(literal),
    }),
  );
  const copy = await (await fetch(`${url}/api/requests/literal/curl`)).text();
  expect(curlResult.parse(JSON.parse(copy)).command).toContain(`--data-raw '@file'"'"'$(literal)'`);
  expect(copy).not.toMatch(/example\.test|x-kera-hop/);
});

it('broadcasts tunnel activation and removal without requiring a traffic write', async () => {
  let status: TunnelStatus = { state: 'starting' };
  const { url } = await setup({
    target: 'http://127.0.0.1:3000',
    tunnel: { getStatus: () => status },
  });
  const next = await subscribe(url);
  expect(await next()).toContain('"tunnelUrl":null');
  status = { state: 'active', url: 'https://fixture.trycloudflare.com' };
  expect(await next()).toContain(
    'event: tunnel\ndata: {"url":"https://fixture.trycloudflare.com"}',
  );
  status = { state: 'failed', message: 'fixture' };
  expect(await next()).toContain('event: tunnel\ndata: {"url":null}');
});

it.each([false, true])(
  'only unmasks explicit raw inspection when policy allows it (%s)',
  async (raw) => {
    const { url } = await setup({ raw });
    const compressed = await fetch(`${url}/api/requests/signed`);
    expect(compressed.headers.get('cache-control')).toBe('no-store');
    const preview = await compressed.text();
    expect(preview).not.toContain('fixture-');
    expect(JSON.parse(preview)).toMatchObject({
      request: {
        mode: 'compressed',
        redacted: true,
        responseHeaders: { 'set-cookie': ['[REDACTED]', '[REDACTED]'] },
        requestBody: { format: 'json', value: { token: '[REDACTED]' } },
      },
    });
    const expanded = await (await fetch(`${url}/api/requests/signed?raw=true`)).text();
    expect(JSON.parse(expanded)).toMatchObject({
      request: { mode: 'raw', redacted: !raw, requestHeaders: { 'accept-language': 'en' } },
    });
    for (const secret of ['fixture-body-secret', 'fixture-query-secret', 'fixture-header-secret']) {
      if (raw) expect(expanded).toContain(secret);
      else expect(expanded).not.toContain(secret);
    }
    expect((await fetch(`${url}/api/requests/signed?raw=1`)).status).toBe(400);
    expect((await fetch(`${url}/api/requests/missing`)).status).toBe(404);
  },
);

it('rejects foreign or missing origins, mismatched host, missing UI header, and unconfirmed deletion', async () => {
  const { url } = await setup();
  const clear = `${url}/api/requests`;
  const replay = `${clear}/signed/replay`;
  const confirmation = { 'X-Kera-Confirm': 'clear' };
  expect((await fetch(replay, mutation('https://example.test', 'POST'))).status).toBe(403);
  expect((await fetch(replay, { method: 'POST', headers: { 'X-Kera-UI': '1' } })).status).toBe(403);
  expect((await fetch(replay, { method: 'POST', headers: { Origin: url } })).status).toBe(403);
  expect((await fetch(replay, mutation(url.replace(host, 'localhost'), 'POST'))).status).toBe(403);
  const hostStatus = await new Promise<number | undefined>((resolve, reject) => {
    get(clear, { headers: { Host: 'example.test' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).once('error', reject);
  });
  expect(hostStatus).toBe(403);
  expect(
    (await fetch(clear, mutation('null', 'DELETE', { confirm: true }, confirmation))).status,
  ).toBe(403);
  expect((await fetch(clear, mutation(url, 'DELETE', { confirm: true }))).status).toBe(400);
  expect(
    (await fetch(clear, mutation(url, 'DELETE', { confirm: false }, confirmation))).status,
  ).toBe(400);
  expect(
    (await fetch(clear, mutation(url, 'DELETE', { confirm: true }, confirmation))).status,
  ).toBe(200);
  expect(await (await fetch(clear)).json()).toMatchObject({ requests: [] });
});

it('streams independent SQLite writes and linked replay outcomes, and diffs edited JSON', async () => {
  const seen: { body: string; override?: string | string[] }[] = [];
  const upstream = await localServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => {
      body += chunk;
    });
    request.once('end', () => {
      const override = request.headers['x-dev-test'];
      seen.push({ body, ...(override === undefined ? {} : { override }) });
      response.writeHead(201).end('accepted');
    });
  });
  cleanup.push(() => upstream.close());
  const { url, dir } = await setup({ target: upstream.url });
  const nextEvent = await subscribe(url);
  expect(await nextEvent()).toContain('event: ready');
  const otherConnection = openDatabase(dir);
  try {
    new RequestRepository(otherConnection, 1000).insert(requestRecord({ id: 'cross-process' }));
  } finally {
    otherConnection.close();
  }
  expect(await nextEvent()).toContain('"captures":[{"id":"cross-process"');

  const replay = `${url}/api/requests/signed/replay`;
  expect((await fetch(replay, mutation(url, 'POST', { targetUrl: upstream.url }))).status).toBe(
    400,
  );
  const original = await fetch(replay, mutation(url, 'POST'));
  expect(original.status).toBe(200);
  expect(await original.json()).toMatchObject({
    ok: true,
    exchange: { replayedFromId: 'signed', responseStatus: 201, redacted: true },
  });
  expect(await nextEvent()).toContain('"replays":[{');

  const updatedBody =
    '{ "type": "invoice.created", "token": "replacement-secret", "amount": 20, "new": true }';
  const edited = await fetch(
    replay,
    mutation(url, 'POST', {
      overrideBody: updatedBody,
      overrideHeaders: { 'X-Dev-Test': 'edited' },
    }),
  );
  const result: unknown = await edited.json();
  expect(edited.status).toBe(200);
  expect(result).toMatchObject({
    warnings: [{ code: 'SIGNATURE_MAY_BE_INVALID' }],
    exchange: { replayedFromId: 'signed', responseStatus: 201, redacted: true },
  });
  expect(result).not.toHaveProperty('exchange.requestBody.value.token', 'replacement-secret');
  if (
    typeof result !== 'object' ||
    result === null ||
    !('id' in result) ||
    typeof result.id !== 'string'
  ) {
    throw new Error('Missing replay ID.');
  }
  expect(await nextEvent()).toContain(result.id);
  expect(seen).toEqual([{ body: signedBody }, { body: updatedBody, override: 'edited' }]);
  const diff = await fetch(`${url}/api/diff?id_a=signed&id_b=${result.id}`);
  expect(await diff.json()).toMatchObject({
    ok: true,
    added: [{ path: '/new', value: true }],
    removed: [{ path: '/old', value: true }],
    changed: [
      { path: '/amount', before: 10, after: 20 },
      { path: '/token', before: '[REDACTED]', after: '[REDACTED]' },
    ],
  });
  expect((await fetch(`${url}/api/diff?id_a=signed&id_b=missing`)).status).toBe(404);
  const cleared = await fetch(
    `${url}/api/requests`,
    mutation(url, 'DELETE', { confirm: true }, { 'X-Kera-Confirm': 'clear' }),
  );
  expect(await cleared.json()).toEqual({ deletedCount: 4 });
  expect(await nextEvent()).toContain('"captures":[],"replays":[]');
});

it('preserves the core guard against replaying into the dashboard itself', async () => {
  const { url } = await setup({ self: true });
  const response = await fetch(`${url}/api/requests/signed/replay`, mutation(url, 'POST'));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: 'DESTINATION_BLOCKED' } });
});
