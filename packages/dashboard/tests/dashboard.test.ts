import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  registerRuntimeInstance,
  RequestRepository,
  type RuntimeTunnelControl,
  startProxyServer,
} from '@kera-internal/core';
import { EventSource } from 'eventsource';
import {
  Window,
  type Document,
  type Element,
  type HTMLButtonElement,
  type HTMLDetailsElement,
  type HTMLElement,
  type HTMLInputElement,
  type HTMLSelectElement,
} from 'happy-dom';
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
  retention = 1000,
  seed = true,
  runtime,
}: {
  target?: string;
  raw?: boolean;
  self?: boolean;
  tunnel?: { getStatus(): TunnelStatus };
  context?: DashboardContext;
  retention?: number;
  seed?: boolean;
  runtime?: { stopSelf: () => void; tunnel?: RuntimeTunnelControl };
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kera-dashboard-test-'));
  cleanup.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const db = openDatabase(dir);
  cleanup.push(() => {
    db.close();
  });
  const repository = new RequestRepository(db, retention);
  if (seed)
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
    ...(runtime ? { runtime: { dataDir: dir, stopSelf: runtime.stopSelf } } : {}),
  });
  cleanup.push(() => dashboard.close());
  let registration: Awaited<ReturnType<typeof registerRuntimeInstance>> | undefined;
  if (runtime) {
    registration = await registerRuntimeInstance(
      dir,
      {
        mode: runtime.tunnel ? 'listen' : 'ui',
        listenHost: host,
        listenPort: runtime.tunnel ? 4100 : socket.port,
        uiPort: socket.port,
      },
      runtime.stopSelf,
      runtime.tunnel,
    );
    cleanup.push(() => registration?.close());
  }
  return { ...dashboard, dir, repository, registration };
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

async function openDashboard(url: string, beforeLoad?: (window: Window) => void) {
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
    window.dispatchEvent(new window.Event('pagehide'));
    await window.happyDOM.close();
  });
  beforeLoad?.(window);
  const { document } = window;
  const errors: string[] = [];
  window.addEventListener('error', (event) => {
    errors.push(event instanceof window.ErrorEvent ? event.message : event.type);
  });
  document.write(await (await fetch(url)).text());
  await window.happyDOM.waitUntilComplete();
  expect(errors).toEqual([]);
  expect(document.getElementById('list-error')?.textContent).toBe('');
  await expect.poll(() => document.querySelector('#live-toggle')?.textContent).toBe('Live');
  return {
    window,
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
  const firstName = () => document.querySelector('#request-list .request-row .name')?.textContent;
  await expect.poll(firstName).toBe('Stripe · invoice.created');
  button('#request-list .request-row')?.click();
  await expect
    .poll(() => document.querySelector('#detail-identity .path')?.textContent)
    .toBe('/webhooks/stripe');

  const payload = JSON.stringify(requestBody, null, 2);
  expect(document.querySelector('#request-panel h3')?.textContent).toBe('What Stripe sent');
  expect(document.querySelector('#request-panel pre')?.textContent).toBe(payload);
  const copyPayload = button('#request-panel [data-copy]');
  expect(copyPayload?.textContent).toBe('Copy payload');
  copyPayload?.click();
  await expect.poll(() => clipboard.readText()).toBe(payload);

  expect(document.querySelector('#response-panel h3')?.textContent).toBe('What your app answered');
  expect(document.querySelector('#response-panel pre')?.textContent).toBe(
    JSON.stringify({ receipt: 'upstream-only' }, null, 2),
  );
  expect(document.querySelector('#response-panel')?.getAttribute('data-tone')).toBe('fail');
  expect(button('#response-panel [data-copy]')?.textContent).toBe('Copy response body');
  button('#copy-curl')?.click();
  await expect
    .poll(() => clipboard.readText())
    .toContain(`--data-raw '${JSON.stringify(requestBody)}'`);
  expect(await clipboard.readText()).not.toContain('upstream-only');
});

it('exports the open capture as copied JSON, a JSON download, and a curl script', async () => {
  const { url } = await setup({ target: 'http://127.0.0.1:3000' });
  const { window, document, clipboard, button } = await openDashboard(url);
  const blobs: Blob[] = [];
  const downloads: string[] = [];
  Object.assign(window.URL, {
    createObjectURL: (blob: Blob) => {
      blobs.push(blob);
      return 'blob:kera-test';
    },
    revokeObjectURL: () => undefined,
  });
  Object.assign(window.HTMLAnchorElement.prototype, {
    click(this: { download: string }) {
      downloads.push(this.download);
    },
  });
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect.poll(() => text(document, '#detail-identity .path')).toBe('/webhooks/stripe');
  await expect
    .poll(() => document.querySelector<HTMLDetailsElement>('#export-menu') !== null)
    .toBe(true);

  button('#copy-json')?.click();
  await expect.poll(() => clipboard.readText()).toContain('"/webhooks/stripe"');
  const copied: unknown = JSON.parse(await clipboard.readText());
  expect(copied).toMatchObject({ method: 'POST', requestBody: { value: { token: '[REDACTED]' } } });
  expect(await clipboard.readText()).not.toContain('fixture-body-secret');

  button('#download-json')?.click();
  await expect.poll(() => downloads).toEqual(['kera-signed.json']);
  expect(JSON.parse((await blobs[0]?.text()) ?? '')).toEqual(copied);

  button('#download-curl')?.click();
  await expect.poll(() => downloads).toEqual(['kera-signed.json', 'kera-signed.sh']);
  const script = await blobs[1]?.text();
  expect(script?.startsWith('#!/bin/sh\ncurl ')).toBe(true);
  expect(script).not.toContain('fixture-body-secret');
});

it('ignores a tunnel poll that fails after the page is closed', async () => {
  const { url } = await setup({ target: 'http://127.0.0.1:3000' });
  let failPoll: () => void = () => undefined;
  const polled = new Promise<void>((resolve) => {
    failPoll = resolve;
  });
  const { window } = await openDashboard(url, (page) => {
    const realFetch = page.fetch.bind(page);
    Object.assign(page, {
      fetch: (input: string, init?: object) =>
        input === '/api/tunnel'
          ? polled.then(() => Promise.reject(new Error('Connection closed.')))
          : realFetch(input, init),
    });
  });
  window.dispatchEvent(new window.Event('pagehide'));
  await window.happyDOM.close();
  failPoll();
  await new Promise((resolve) => setTimeout(resolve, 50));
});

const text = (document: Document, selector: string) =>
  document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim();

it('shows the identity line, outcome headline and journey for a crashed Stripe webhook', async () => {
  const { url } = await setup({ target: 'http://127.0.0.1:3000', context: headerContext });
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect
    .poll(() => text(document, '#detail-headline'))
    .toBe('Your app crashed on this request');

  expect(text(document, '#detail-identity .method')).toBe('POST');
  expect(text(document, '#detail-identity .path')).toBe('/webhooks/stripe');
  expect(text(document, '#detail-identity .meta')).toMatch(/^\d\d:\d\d:\d\d · .+ · ID signed$/);
  expect(text(document, '#detail-guidance')).toBe(
    'Read the error your app sent back, fix the handler, then replay this exact request to check the fix.',
  );
  const steps = [...document.querySelectorAll('#journey li.step')];
  expect(steps.map((step) => step.getAttribute('data-step'))).toEqual([
    'sent',
    'caught',
    'handled',
    'result',
  ]);
  expect(steps[0]?.textContent).toContain('Stripe');
  expect(steps[0]?.textContent).toContain('invoice.created');
  expect(steps[0]?.querySelector('.provider svg')).not.toBeNull();
  expect(steps[1]?.textContent).toContain('Saved, secrets hidden');
  expect(steps[2]?.textContent).toContain('127.0.0.1:3000');
  expect(steps[3]?.textContent).toContain('Crashed · 503');
  expect(steps[3]?.getAttribute('data-tone')).toBe('fail');
  expect(
    ['#replay', '#ask-agent', '#edit-replay', '#copy-curl', '#compare'].map((id) =>
      text(document, id),
    ),
  ).toEqual(['Replay request', 'Ask your agent', 'Edit and replay', 'Copy as curl', 'Compare…']);
});

it('shows the no-response headline and journey for a connection error', async () => {
  const { url, repository } = await setup({
    target: 'http://127.0.0.1:3000',
    context: headerContext,
  });
  repository.insert(
    requestRecord({
      id: 'refused',
      path: '/ping',
      responseStatus: null,
      errorMessage: 'connect ECONNREFUSED 127.0.0.1:3000',
      timestamp: Date.now() + 10,
    }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="refused"]')).not.toBeNull();
  button('[data-id="refused"]')?.click();
  await expect.poll(() => text(document, '#detail-headline')).toBe("Kera couldn't reach your app");
  expect(text(document, '#detail-guidance')).toBe(
    'Is your app running on 127.0.0.1:3000? Start it, then replay.',
  );
  const steps = [...document.querySelectorAll('#journey li.step')];
  expect(steps[0]?.textContent).toContain('A client');
  expect(steps[2]?.textContent).toContain('no answer');
  expect(steps[3]?.textContent).toContain('No response');
  expect(steps[3]?.getAttribute('data-tone')).toBe('fail');
});

it('copies the path and the agent prompt', async () => {
  const { url } = await setup({ target: 'http://127.0.0.1:3000' });
  const { document, clipboard, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect.poll(() => text(document, '#detail-headline')).toBeTruthy();

  button('#copy-path')?.click();
  await expect.poll(() => clipboard.readText()).toBe('/webhooks/stripe');

  const ask = button('#ask-agent');
  expect(ask?.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector<HTMLElement>('#agent-panel')?.hidden).toBe(true);
  ask?.click();
  expect(ask?.getAttribute('aria-expanded')).toBe('true');
  expect(ask?.getAttribute('aria-controls')).toBe('agent-panel');
  const prompt =
    'Use Kera to inspect request signed (POST /webhooks/stripe, failed with 503).\n' +
    'Find why my handler crashed, fix it, then replay the request to confirm.';
  expect(document.querySelector('#agent-panel pre')?.textContent).toBe(prompt);
  const copy = button('#agent-copy');
  copy?.click();
  await expect.poll(() => clipboard.readText()).toBe(prompt);
  expect(copy?.textContent).toBe('Copied');
});

it('disables replay buttons with an explanation when no target is set', async () => {
  const { url } = await setup();
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect.poll(() => text(document, '#detail-headline')).toBeTruthy();
  for (const id of ['#replay', '#edit-replay']) {
    expect(button(id)?.disabled).toBe(true);
    expect(button(id)?.title).toBe('Set a target with --target to enable replay.');
  }
  expect(button('#copy-curl')?.disabled).toBe(false);
});

it('renders a script-like path in the agent panel as text', async () => {
  const { url, repository } = await setup();
  repository.insert(
    requestRecord({
      id: 'markup',
      path: '/x<script>alert(1)</script>',
      responseStatus: 500,
      timestamp: Date.now() + 10,
    }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="markup"]')).not.toBeNull();
  button('[data-id="markup"]')?.click();
  await expect
    .poll(() => text(document, '#detail-identity .path'))
    .toBe('/x<script>alert(1)</script>');
  button('#ask-agent')?.click();
  expect(document.querySelector('#agent-panel pre')?.textContent).toContain(
    'POST /x<script>alert(1)</script>, failed with 500',
  );
  expect(document.querySelector('#detail-card script, #agent-panel script')).toBeNull();
});

const jsonCapture = (id: string, response: unknown, request: unknown, responseStatus = 500) =>
  requestRecord({
    id,
    path: '/webhooks/app',
    responseStatus,
    requestHeaders: { 'content-type': 'application/json' },
    requestBody: Buffer.from(JSON.stringify(request)),
    requestBodySize: Buffer.byteLength(JSON.stringify(request)),
    responseHeaders: { 'content-type': 'application/json' },
    responseBody: Buffer.from(JSON.stringify(response)),
    responseBodySize: Buffer.byteLength(JSON.stringify(response)),
    timestamp: Date.now() + 10,
  });

it('shows both bodies side by side with the possible-cause highlight for a null access', async () => {
  const { url, repository } = await setup();
  repository.insert(
    jsonCapture(
      'null-access',
      { error: "Cannot read properties of null (reading 'email')" },
      { id: 'evt', data: { object: { customer: null } } },
    ),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="null-access"]')).not.toBeNull();
  button('[data-id="null-access"]')?.click();
  await expect.poll(() => document.querySelector('#request-panel mark.cause')).not.toBeNull();
  expect(document.querySelector('#request-panel h3')?.textContent).toBe('What the client sent');
  expect(document.querySelector('#request-panel .size')?.textContent).toMatch(/^\d+ bytes · JSON$/);
  expect(document.querySelectorAll('#request-panel mark.cause')).toHaveLength(1);
  expect(document.querySelector('#request-panel mark.cause')?.textContent).toBe('null');
  expect(text(document, '#possible-cause')).toBe(
    "Possible cause: your app's error mentions reading a property of null.",
  );
  expect(document.querySelector('#response-panel')?.getAttribute('data-tone')).toBe('fail');
  expect(document.querySelector('#response-panel pre')?.textContent).toContain('Cannot read');
  expect(document.querySelector('#result-error-line, #journey .error-line')?.textContent).toContain(
    'Cannot read',
  );
});

it('names the key in the possible-cause line when the error mentions one', async () => {
  const { url, repository } = await setup();
  repository.insert(
    jsonCapture('key-named', { error: 'missing field "plan_id"' }, { plan_id: null, id: 'x' }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="key-named"]')).not.toBeNull();
  button('[data-id="key-named"]')?.click();
  await expect.poll(() => document.querySelector('#possible-cause')).not.toBeNull();
  expect(text(document, '#possible-cause')).toBe(
    "Possible cause: your app's error mentions `plan_id`.",
  );
});

it('shows no possible-cause line when no rule matches', async () => {
  const { url, repository } = await setup();
  repository.insert(jsonCapture('no-hint', { error: 'boom' }, { id: 'x', customer: null }));
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="no-hint"]')).not.toBeNull();
  button('[data-id="no-hint"]')?.click();
  await expect.poll(() => document.querySelector('#response-panel pre')).not.toBeNull();
  expect(document.querySelector('#possible-cause')).toBeNull();
  expect(document.querySelector('#request-panel mark')).toBeNull();
});

it('shows the connection error in the response panel when nothing answered', async () => {
  const { url, repository } = await setup();
  repository.insert(
    requestRecord({
      id: 'refused-body',
      responseStatus: null,
      errorMessage: 'connect ECONNREFUSED 127.0.0.1:3000',
      timestamp: Date.now() + 10,
    }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="refused-body"]')).not.toBeNull();
  button('[data-id="refused-body"]')?.click();
  await expect
    .poll(() => document.querySelector('#response-panel pre')?.textContent)
    .toBe('connect ECONNREFUSED 127.0.0.1:3000');
});

it('opens Advanced with a, shows Hidden for redacted headers, and switches to Raw', async () => {
  const { url } = await setup({ raw: true });
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect.poll(() => document.querySelector('#request-panel pre')).not.toBeNull();
  const advanced = document.querySelector<HTMLDetailsElement>('details#advanced');
  expect(advanced?.open).toBe(false);

  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  expect(advanced?.open).toBe(true);
  expect(window.localStorage.getItem('kera-advanced')).toBe('true');
  const grids = document.querySelectorAll('#advanced .header-grid');
  expect(grids).toHaveLength(2);
  expect(text(document, '#advanced')).toContain('Request · 3');
  expect(document.querySelector('#advanced .pill')?.textContent).toBe('Hidden');
  expect(document.querySelector('#advanced')?.textContent).not.toContain('fixture-header-secret');
  button('#advanced [data-copy]')?.click();

  button('[data-advanced-tab="query"]')?.click();
  expect(text(document, '#advanced-content')).toContain('region');
  button('[data-advanced-tab="timing"]')?.click();
  expect(text(document, '#advanced-content')).toContain('Duration');
  button('[data-advanced-tab="raw"]')?.click();
  await expect
    .poll(() => document.querySelector('#advanced-content')?.textContent)
    .toContain('fixture-header-secret');
  expect(text(document, '#advanced-content')).toContain('Unredacted');

  document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  expect(advanced?.open).toBe(false);
  expect(window.localStorage.getItem('kera-advanced')).toBe('false');
});

it('shows the first-run guide for an empty store and switches to the inspector on the first capture', async () => {
  const { url, repository } = await setup({ seed: false, context: headerContext });
  const { document, clipboard, button } = await openDashboard(url);
  const firstRun = document.querySelector<HTMLElement>('#first-run');
  await expect.poll(() => firstRun?.hidden).toBe(false);
  expect(document.querySelector<HTMLElement>('.workspace')?.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('#address-pill')?.hidden).toBe(true);
  expect(text(document, '#first-run h1')).toBe('Waiting for your first request');
  expect(text(document, '#first-run .first-run-lede')).toBe(
    'Kera sits in front of your app. Anything sent to it is passed along to 127.0.0.1:3000, and Kera keeps a copy you can inspect and replay.',
  );
  const steps = [...document.querySelectorAll('#first-run .journey li.step')];
  expect(steps.map((step) => step.getAttribute('data-step'))).toEqual([
    'sent',
    'caught',
    'handled',
    'result',
  ]);
  expect(steps[0]?.textContent).toContain('A service or you');
  expect(steps[1]?.getAttribute('data-lit')).toBe('true');
  expect(steps[1]?.textContent).toContain(':4100 · ready');
  expect(steps[3]?.textContent).toContain('Shown here');
  expect([...document.querySelectorAll('#first-run h2')].map((h) => h.textContent)).toEqual([
    'From Stripe, GitHub and other services',
    'From this computer',
    'Watch it appear here',
  ]);
  expect(text(document, '#first-run [data-step-card="services"]')).toContain(
    'https://<public-url>/webhooks/stripe',
  );
  expect(text(document, '#first-run [data-step-card="services"]')).toContain(
    'kera listen 3000 --tunnel',
  );
  expect(text(document, '#first-run [data-step-card="services"]')).toContain(
    'keep signature checks on',
  );
  const local = document.querySelector('#first-run [data-step-card="local"]');
  expect(local?.textContent).toContain('http://127.0.0.1:4100');
  const curl =
    'curl -X POST http://127.0.0.1:4100/webhooks/test -H \'content-type: application/json\' -d \'{"hello":"kera"}\'';
  expect(local?.textContent.replace(/\s+/g, ' ')).toContain(curl);
  button('#first-run [data-copy="curl"]')?.click();
  await expect.poll(() => clipboard.readText()).toBe(curl);
  button('#first-run [data-copy="local-address"]')?.click();
  await expect.poll(() => clipboard.readText()).toBe('http://127.0.0.1:4100');
  button('#first-run [data-copy="tunnel-command"]')?.click();
  await expect.poll(() => clipboard.readText()).toBe('kera listen 3000 --tunnel');

  repository.insert(requestRecord({ id: 'first', path: '/first', timestamp: Date.now() }));
  await expect.poll(() => firstRun?.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>('.workspace')?.hidden).toBe(false);
  expect(document.querySelector<HTMLElement>('#address-pill')?.hidden).toBe(false);
  await expect.poll(() => button('[data-id="first"]')).not.toBeNull();
});

it('shows the kera listen command on first run when there is no proxy', async () => {
  const { url } = await setup({
    seed: false,
    context: { ...headerContext, proxyAddress: null },
  });
  const { document } = await openDashboard(url);
  await expect.poll(() => document.querySelector<HTMLElement>('#first-run')?.hidden).toBe(false);
  const local = text(document, '#first-run [data-step-card="local"]');
  expect(local).toContain('kera listen 3000');
  expect(local).not.toContain('--dashboard');
  expect(local).not.toContain('curl -X POST');
  expect(local).not.toContain('http://127.0.0.1');
});

it('shows the public URL in the services step when a tunnel is active, and the tunnel command when it is not', async () => {
  let status: TunnelStatus = { state: 'idle' };
  const { url } = await setup({
    seed: false,
    target: 'http://127.0.0.1:3000',
    context: headerContext,
    tunnel: { getStatus: () => status },
  });
  const { document, clipboard, button } = await openDashboard(url);
  await expect.poll(() => document.querySelector<HTMLElement>('#first-run')?.hidden).toBe(false);
  const services = () => text(document, '#first-run [data-step-card="services"]');

  expect(services()).toContain('kera listen 3000 --tunnel');
  status = { state: 'active', url: 'https://fixture.trycloudflare.com' };
  await expect
    .poll(services, { timeout: 3000 })
    .toContain('https://fixture.trycloudflare.com/webhooks/stripe');
  expect(services()).not.toContain('--tunnel');
  const copy = button('#first-run [data-copy="public-url"]');
  expect(copy?.classList.contains('primary')).toBe(true);
  copy?.click();
  await expect.poll(() => clipboard.readText()).toBe('https://fixture.trycloudflare.com');
});

it('collapses and expands the request list with the narrow-screen toggle', async () => {
  const { url } = await setup();
  const { document, button } = await openDashboard(url);
  const toggle = button('#list-toggle');
  const stream = document.querySelector('.stream');
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  toggle?.click();
  expect(stream?.hasAttribute('data-collapsed')).toBe(true);
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  expect(toggle?.textContent).toBe('Show list');
  toggle?.click();
  expect(stream?.hasAttribute('data-collapsed')).toBe(false);
  expect(toggle?.textContent).toBe('Hide list');
});

it('shows a hint instead of a blank pane before a request is selected', async () => {
  const { url } = await setup();
  const { document } = await openDashboard(url);
  expect(document.querySelector('.detail-empty h2')?.textContent).toBe('Select a request');
  expect(document.querySelector<HTMLElement>('#inspector')?.hidden).toBe(true);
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
  const working = '#request-list [data-group="working"] .request-row';
  await expect
    .poll(() => document.querySelector(`${working} .name`)?.textContent)
    .toBe('POST /compressed');
  button(working)?.click();
  await expect
    .poll(() => document.querySelector('#detail-identity .path')?.textContent)
    .toBe('/compressed');
  expect(document.querySelector('#response-panel pre')?.textContent).toBe(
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

  const { document } = await openDashboard(url);
  const paths = () =>
    [...document.querySelectorAll('#request-list .request-row .name')].map(
      (name) => name.textContent,
    );
  await expect.poll(paths).toEqual(['Stripe · invoice.created']);
  const capture = await fetch(`${proxyPort.url}/local-capture`);
  expect(capture.status).toBe(201);
  await capture.arrayBuffer();
  await expect.poll(paths).toEqual(['Stripe · invoice.created', 'GET /local-capture']);

  const replay = await fetch(`${url}/api/requests/signed/replay`, mutation(url, 'POST'));
  expect(replay.status).toBe(200);
  await replay.arrayBuffer();
  await expect
    .poll(() => document.querySelector('#request-list .replay-note')?.textContent)
    .toBe('Replayed once · now working');
  expect(paths()).toEqual(['Stripe · invoice.created', 'GET /local-capture']);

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
  expect(paths()).toEqual(['Stripe · invoice.created', 'GET /local-capture']);
  vi.advanceTimersByTime(1000);
  const livePaths = ['POST /external-capture', 'Stripe · invoice.created', 'GET /local-capture'];
  await expect.poll(paths).toEqual(livePaths);

  const toggle = document.querySelector<HTMLElement>('#live-toggle');
  expect(toggle?.textContent).toBe('Live');
  toggle?.click();
  repository.insert(
    requestRecord({
      id: 'queued',
      path: '/paused-capture',
      timestamp: Date.now(),
    }),
  );
  await expect.poll(() => toggle?.textContent).toBe('Paused · 1 new');
  expect(paths()).toEqual(livePaths);
  toggle?.click();
  await expect.poll(paths).toEqual(['POST /paused-capture', ...livePaths]);
  expect(toggle?.textContent).toBe('Live');
}, 15_000);

it('serves local assets and filters by search, status class, provider, path and limit', async () => {
  const { url, repository } = await setup();
  repository.insert(requestRecord({ id: 'success', path: '/health', timestamp: Date.now() }));
  const page = await fetch(url);
  expect(await page.text()).toContain('id="request-list"');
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
    'kera-logo-dark.svg',
    'kera-logo-light.svg',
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
  expect(document.getElementById('logo')?.getAttribute('src')).toBe('/kera-logo-light.svg');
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
  expect(pill?.textContent).toContain('your app :3000');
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
  expect(panel?.textContent).not.toContain('Local address');
});

it('moves between request tabs with the arrow keys and links them to the list', async () => {
  const { url } = await setup();
  const { document } = await openDashboard(url);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const tabs = [...document.querySelectorAll<HTMLElement>('.request-tabs [role=tab]')];
  expect(tabs.map((tab) => tab.getAttribute('aria-controls'))).toEqual(
    Array(3).fill('request-list'),
  );
  expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);

  tabs[0]?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
  expect(document.activeElement).toBe(tabs[1]);

  tabs[1]?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  expect(document.activeElement).toBe(tabs[2]);
  tabs[2]?.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  expect(document.activeElement).toBe(tabs[0]);
});

it('describes the filter popup and the live toggle without contradicting their labels', async () => {
  const { url } = await setup();
  const { document, button } = await openDashboard(url);
  expect(button('#filter-button')?.getAttribute('aria-haspopup')).toBe('dialog');
  expect(document.querySelector('#filter-menu')?.getAttribute('role')).toBe('dialog');
  const live = button('#live-toggle');
  expect(live?.hasAttribute('aria-pressed')).toBe(false);
  expect(live?.getAttribute('aria-label')).toBe('Live. Pause updates');
  live?.click();
  expect(live?.getAttribute('aria-label')).toBe('Paused, 0 new. Resume live updates');
});

it('retries the inspection when the same row is selected again after a failed load', async () => {
  const { url } = await setup({ target: 'http://127.0.0.1:3000', context: headerContext });
  const { document, button } = await openDashboard(url);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const realFetch = window.fetch.bind(window);
  let failures = 1;
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    value: async (input: string, init?: Parameters<typeof realFetch>[1]) => {
      if (input.includes('/api/requests/signed') && failures-- > 0) {
        return new window.Response('{"error":"temporary"}', { status: 500 });
      }
      return realFetch(input, init);
    },
  });
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect
    .poll(() => document.querySelector('#inspect-message')?.classList.contains('error'))
    .toBe(true);
  button('#request-list .request-row')?.click();
  await expect
    .poll(() => text(document, '#detail-headline'))
    .toBe('Your app crashed on this request');
});

it('opens Compare with this replay as A and its original as B', async () => {
  const { url, repository } = await setup();
  repository.insert(
    requestRecord({ id: 'again', replayedFromId: 'signed', timestamp: Date.now() }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list [data-id="again"]')).not.toBeNull();
  button('#request-list [data-id="again"]')?.click();
  await expect.poll(() => text(document, '#detail-identity .path')).not.toBe('');
  button('#compare')?.click();
  expect(document.querySelector<HTMLInputElement>('#diff-a')?.value).toBe('again');
  expect(document.querySelector<HTMLInputElement>('#diff-b')?.value).toBe('signed');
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
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  session?.click();
  expect(panel?.hidden).toBe(false);
  expect(session?.getAttribute('aria-expanded')).toBe('true');
  expect(panel?.querySelector('#session-title')?.textContent).toBe('Stored traffic');
  expect(panel?.textContent).toContain('1 of 500 kept · ~/.kera');
  expect(panel?.textContent).toContain(
    'Kera keeps the newest 500 requests. Change it with --max-requests.',
  );
  expect(panel?.textContent).not.toContain('Local address');
  await expect
    .poll(() => document.querySelector<HTMLElement>('#session-running')?.hidden)
    .toBe(true);

  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(panel?.hidden).toBe(true);
  expect(document.activeElement).toBe(session);

  session?.click();
  const clear = Array.from(panel?.querySelectorAll('button') ?? []).find(
    ({ textContent }) => textContent.trim() === 'Clear traffic…',
  );
  clear?.click();
  expect(confirm).toHaveBeenCalledOnce();
  await expect.poll(() => button('#request-list .request-row')).toBeNull();
  const announcement = document.querySelector<HTMLElement>('#announcement');
  expect(announcement?.hidden).toBe(false);
  expect(announcement?.textContent).toContain('Deleted 1 capture.');
  button('#announcement [data-dismiss]')?.click();
  expect(announcement?.hidden).toBe(true);
}, 15_000);

const listNames = (document: Document, group?: string) =>
  [
    ...document.querySelectorAll(
      `#request-list ${group ? `[data-group="${group}"] ` : ''}.request-row .name`,
    ),
  ].map(({ textContent }) => textContent);
const tabCounts = (document: Document) =>
  [...document.querySelectorAll('.request-tabs [role=tab]')].map(({ textContent }) =>
    textContent.replace(/\s+/g, ' ').trim(),
  );

it('groups captures into Needs attention and Working with counts and tab filtering', async () => {
  const { url, repository } = await setup();
  const now = Date.now();
  repository.insert(requestRecord({ id: 'works', path: '/health', timestamp: now }));
  repository.insert(
    requestRecord({ id: 'rejected', path: '/reject', responseStatus: 404, timestamp: now + 1 }),
  );
  const { document } = await openDashboard(url);
  await expect
    .poll(() => listNames(document, 'attention'))
    .toEqual(['POST /reject', 'Stripe · invoice.created']);
  expect(listNames(document, 'working')).toEqual(['POST /health']);
  expect(tabCounts(document)).toEqual(['All 3', 'Needs attention 2', 'Working 1']);
  expect(document.querySelector('[data-group="attention"] h2')?.textContent).toBe(
    'Needs attention',
  );

  document.querySelector<HTMLElement>('[data-tab="attention"]')?.click();
  expect(document.querySelector('[data-group="working"]')).toBeNull();
  expect(listNames(document)).toHaveLength(2);
  document.querySelector<HTMLElement>('[data-tab="working"]')?.click();
  expect(document.querySelector('[data-group="attention"]')).toBeNull();
  expect(listNames(document)).toEqual(['POST /health']);
  expect(document.querySelector('[data-tab="working"]')?.getAttribute('aria-selected')).toBe(
    'true',
  );
  expect(document.querySelector('.keyboard-hint')?.textContent.replace(/\s+/g, ' ')).toContain(
    'j / k move · r replay · c copy curl · a advanced',
  );
});

it('nests a replay under its original and moves it to Working when the replay succeeds', async () => {
  const { url, repository } = await setup();
  const now = Date.now();
  repository.insert(
    requestRecord({
      id: 'fail-replay',
      replayedFromId: 'signed',
      responseStatus: 500,
      timestamp: now,
    }),
  );
  const { document } = await openDashboard(url);
  await expect
    .poll(() => document.querySelector('.replay-note')?.textContent)
    .toBe('Replayed once · still failing');
  expect(listNames(document)).toEqual(['Stripe · invoice.created']);
  expect(document.querySelector('[data-group="attention"] .replay-note')).not.toBeNull();

  repository.insert(
    requestRecord({
      id: 'ok-replay',
      replayedFromId: 'fail-replay',
      responseStatus: 200,
      timestamp: now + 1,
    }),
  );
  await expect
    .poll(() => document.querySelector('[data-group="working"] .replay-note')?.textContent)
    .toBe('Replayed 2× · now working');
  expect(document.querySelector('[data-group="attention"]')).toBeNull();
  expect(listNames(document)).toEqual(['Stripe · invoice.created']);
  expect(tabCounts(document)).toEqual(['All 1', 'Needs attention 0', 'Working 1']);

  repository.insert(
    requestRecord({
      id: 'orphan',
      replayedFromId: 'pruned-original-id',
      responseStatus: 500,
      timestamp: now + 2,
    }),
  );
  await expect
    .poll(() => document.querySelector('.replay-of')?.textContent)
    .toBe('Replay of pruned-o');
});

it('filters by provider, status family and replays only from the Filter menu', async () => {
  const { url, repository } = await setup();
  const now = Date.now();
  repository.insert(
    requestRecord({ id: 'gh', provider: 'github', eventType: 'push', timestamp: now }),
  );
  repository.insert(
    requestRecord({ id: 'plain', path: '/orders', responseStatus: 404, timestamp: now + 1 }),
  );
  repository.insert(
    requestRecord({ id: 'rep', replayedFromId: 'plain', responseStatus: 404, timestamp: now + 2 }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => listNames(document)).toHaveLength(3);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const change = (node: Element | null) =>
    node?.dispatchEvent(new window.Event('change', { bubbles: true }));
  const menu = document.querySelector<HTMLElement>('#filter-menu');
  expect(menu?.hidden).toBe(true);
  button('#filter-button')?.click();
  expect(menu?.hidden).toBe(false);
  expect(button('#filter-button')?.getAttribute('aria-expanded')).toBe('true');

  const provider = document.querySelector<HTMLSelectElement>('#filter-provider');
  if (!provider) throw new Error('Expected the provider select.');
  provider.value = 'github';
  change(provider);
  expect(listNames(document)).toEqual(['GitHub · push']);
  provider.value = '';
  change(provider);

  const family = (value: string) => {
    const radio = document.querySelector<HTMLInputElement>(
      `input[name="status-family"][value="${value}"]`,
    );
    if (!radio) throw new Error('Expected a status radio.');
    radio.checked = true;
    change(radio);
  };
  family('4xx');
  expect(listNames(document)).toEqual(['POST /orders']);
  family('5xx');
  expect(listNames(document)).toEqual(['Stripe · invoice.created']);
  family('none');
  expect(listNames(document)).toEqual([]);
  expect(document.querySelector<HTMLElement>('#empty')?.hidden).toBe(false);
  family('all');

  const replays = document.querySelector<HTMLInputElement>('#replays-only');
  if (!replays) throw new Error('Expected the replays checkbox.');
  replays.checked = true;
  change(replays);
  expect(listNames(document)).toEqual(['POST /orders']);

  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(menu?.hidden).toBe(true);
  expect(document.activeElement).toBe(button('#filter-button'));
});

it('loads older captures from the end of the list without duplicates', async () => {
  const { url, repository } = await setup({ retention: 1200 });
  for (let index = 0; index < 1099; index += 1) {
    repository.insert(
      requestRecord({ id: `old-${String(index)}`, timestamp: 1_600_000_000_000 + index }),
    );
  }
  const { document, button } = await openDashboard(url);
  const ids = () =>
    [...document.querySelectorAll('#request-list .request-row')].map((row) =>
      row.getAttribute('data-id'),
    );
  await expect.poll(() => ids().length).toBe(1000);
  expect(tabCounts(document)[0]).toBe('All 1000+');
  expect(document.querySelector<HTMLElement>('#load-older')?.hidden).toBe(false);

  button('#load-older')?.click();
  await expect.poll(() => ids().length).toBe(1100);
  expect(new Set(ids()).size).toBe(1100);
  expect(tabCounts(document)[0]).toBe('All 1100');
  expect(document.querySelector<HTMLElement>('#load-older')?.hidden).toBe(true);

  repository.insert(requestRecord({ id: 'fresh', path: '/fresh', timestamp: Date.now() }));
  await expect.poll(() => ids().length).toBe(1101);
  expect(new Set(ids()).size).toBe(1101);
  expect(tabCounts(document)[0]).toBe('All 1101');
}, 40_000);

it('drops rows the store pruned and hides Load older once everything is loaded', async () => {
  const { url, repository } = await setup({ retention: 1000, seed: false });
  for (let index = 0; index < 1000; index += 1) {
    repository.insert(
      requestRecord({ id: `old-${String(index)}`, timestamp: 1_600_000_000_000 + index }),
    );
  }
  const { document } = await openDashboard(url);
  const ids = () =>
    [...document.querySelectorAll('#request-list .request-row')].map((row) =>
      row.getAttribute('data-id'),
    );
  await expect.poll(() => ids().length).toBe(1000);
  expect(document.querySelector<HTMLElement>('#load-older')?.hidden).toBe(true);
  expect(tabCounts(document)[0]).toBe('All 1000');

  repository.insert(requestRecord({ id: 'fresh', timestamp: Date.now() }));
  await expect.poll(() => ids()[0]).toBe('fresh');
  expect(ids()).toHaveLength(1000);
  expect(ids()).not.toContain('old-0');
  expect(document.querySelector<HTMLElement>('#load-older')?.hidden).toBe(true);
  expect(tabCounts(document)[0]).toBe('All 1000');
}, 40_000);

it('keeps the Raw tab loading when another request is selected', async () => {
  const { url, repository } = await setup({ raw: true });
  repository.insert(
    requestRecord({
      id: 'raw-b',
      path: '/b',
      requestHeaders: { 'x-marker': 'second-request-header' },
      timestamp: Date.now() + 10,
    }),
  );
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('[data-id="signed"]')).not.toBeNull();
  button('[data-id="signed"]')?.click();
  await expect.poll(() => document.querySelector('#request-panel pre')).not.toBeNull();
  const advanced = document.querySelector<HTMLDetailsElement>('details#advanced');
  if (advanced) advanced.open = true;
  button('[data-advanced-tab="raw"]')?.click();
  await expect
    .poll(() => document.querySelector('#advanced-content')?.textContent)
    .toContain('fixture-header-secret');
  button('[data-id="raw-b"]')?.click();
  await expect
    .poll(() => document.querySelector('#advanced-content')?.textContent)
    .toContain('second-request-header');
});

it('labels the Raw tab Redacted under the default redaction policy', async () => {
  const { url } = await setup();
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect.poll(() => document.querySelector('#request-panel pre')).not.toBeNull();
  button('[data-advanced-tab="raw"]')?.click();
  await expect.poll(() => document.querySelector('#advanced-content .badge')).not.toBeNull();
  expect(document.querySelector('#advanced-content .badge')?.textContent).toBe('Redacted');
  expect(document.querySelector('#advanced-content')?.textContent).not.toContain(
    'fixture-header-secret',
  );
});

it('hides the detail card on close so r and c no longer act on it', async () => {
  const { url } = await setup();
  const { document, button } = await openDashboard(url);
  await expect.poll(() => button('#request-list .request-row')).not.toBeNull();
  button('#request-list .request-row')?.click();
  await expect.poll(() => text(document, '#detail-headline')).toBeTruthy();
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  document.body.dispatchEvent(
    new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  expect(document.querySelector<HTMLElement>('#detail-card')?.hidden).toBe(true);
});

it('shows when the live connection is lost', async () => {
  const dashboard = await setup();
  const { document } = await openDashboard(dashboard.url);
  const session = document.querySelector('#session-button');
  await expect.poll(() => session?.getAttribute('data-connection')).toBe('live');
  await dashboard.close();
  await expect
    .poll(() => session?.getAttribute('data-connection'), { timeout: 5000 })
    .toBe('offline');
  expect(session?.getAttribute('aria-label')).toContain('disconnected');
});

it('ignores an older page that resolves after the search changed', async () => {
  const { url, repository } = await setup({ retention: 3000, seed: false });
  for (let index = 0; index < 1100; index += 1) {
    repository.insert(
      requestRecord({
        id: `foo-${String(index)}`,
        path: '/foo',
        timestamp: 1_600_000_000_000 + index,
      }),
    );
  }
  repository.insert(requestRecord({ id: 'bar-1', path: '/bar', timestamp: 1_700_000_000_000 }));
  const { document, button } = await openDashboard(url);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const realFetch = window.fetch.bind(window);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  Object.defineProperty(window, 'fetch', {
    configurable: true,
    value: async (input: string, init?: Parameters<typeof realFetch>[1]) => {
      const response = await realFetch(input, init);
      if (input.includes('before_timestamp')) await held;
      return response;
    },
  });
  const search = document.querySelector<HTMLInputElement>('input[name="search"]');
  if (!search) throw new Error('Expected search.');
  const names = () =>
    [...document.querySelectorAll('#request-list .request-row .name')].map((n) => n.textContent);
  await expect.poll(() => names().length).toBe(1000);
  button('#load-older')?.click();
  search.value = 'bar';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await expect.poll(() => names()).toEqual(['POST /bar']);
  release();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(names()).toEqual(['POST /bar']);
}, 40_000);

it('renders markup in paths and event types as text', async () => {
  const { url, repository } = await setup();
  repository.insert(
    requestRecord({
      id: 'markup',
      path: '/x<img src=x onerror=alert(1)>',
      provider: 'stripe',
      eventType: '<img src=x onerror=alert(2)>',
      timestamp: Date.now(),
    }),
  );
  repository.insert(
    requestRecord({
      id: 'markup-path',
      path: '/y<script>alert(3)</script>',
      timestamp: Date.now() + 1,
    }),
  );
  const { document } = await openDashboard(url);
  await expect.poll(() => listNames(document)).toContain('POST /y<script>alert(3)</script>');
  expect(listNames(document)).toContain('Stripe · <img src=x onerror=alert(2)>');
  expect(document.querySelector('#request-list img')).toBeNull();
  expect(document.querySelector('#request-list script')).toBeNull();
});

it('shows a long path truncated without overflow', async () => {
  const { url, repository } = await setup();
  const path = `/${'a'.repeat(1999)}`;
  repository.insert(requestRecord({ id: 'long', path, timestamp: Date.now() }));
  const { document } = await openDashboard(url);
  await expect.poll(() => document.querySelector(`[data-id="long"] .name`)).not.toBeNull();
  expect(document.querySelector('[data-id="long"] .name')?.getAttribute('title')).toBe(
    `POST ${path}`,
  );
  const css = readFileSync(new URL('../ui/style.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.request-row \.name \{[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;/);
});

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

it('flags and unflags a capture over the API', async () => {
  const { url } = await setup();
  const flag = `${url}/api/requests/signed/flag`;
  const flagged = async () => {
    const list = z
      .object({ requests: z.array(z.object({ id: z.string(), flagged: z.boolean() })) })
      .parse(await (await fetch(`${url}/api/requests`)).json());
    const detail = z
      .object({ request: z.object({ flagged: z.boolean() }) })
      .parse(await (await fetch(`${url}/api/requests/signed`)).json());
    return [list.requests[0]?.flagged, detail.request.flagged];
  };
  expect(await flagged()).toEqual([false, false]);
  const on = await fetch(flag, mutation(url, 'POST', { flagged: true }));
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual({ ok: true, flagged: true });
  expect(await flagged()).toEqual([true, true]);
  expect((await fetch(flag, mutation(url, 'POST', { flagged: true }))).status).toBe(200);
  expect((await fetch(flag, mutation(url, 'POST', { flagged: false }))).status).toBe(200);
  expect(await flagged()).toEqual([false, false]);
});

it('rejects flag requests from other origins, hosts or without the UI header', async () => {
  const { url, repository } = await setup();
  const flag = `${url}/api/requests/signed/flag`;
  const body = JSON.stringify({ flagged: true });
  expect(
    (await fetch(flag, mutation('https://example.test', 'POST', { flagged: true }))).status,
  ).toBe(403);
  expect((await fetch(flag, { method: 'POST', headers: { 'X-Kera-UI': '1' }, body })).status).toBe(
    403,
  );
  expect((await fetch(flag, { method: 'POST', headers: { Origin: url }, body })).status).toBe(403);
  expect(
    (await fetch(flag, mutation(url.replace(host, 'localhost'), 'POST', { flagged: true }))).status,
  ).toBe(403);
  const hostStatus = await new Promise<number | undefined>((resolve, reject) => {
    get(flag, { headers: { Host: 'example.test' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).once('error', reject);
  });
  expect(hostStatus).toBe(403);
  expect(repository.getById('signed')?.flagged).toBe(false);
});

it('rejects malformed flag bodies and unknown captures without changing anything', async () => {
  const { url, repository } = await setup();
  const flag = `${url}/api/requests/signed/flag`;
  for (const body of [{}, { flagged: 'yes' }, { flagged: true, extra: 1 }, { flagged: 1 }]) {
    expect((await fetch(flag, mutation(url, 'POST', body))).status).toBe(400);
  }
  const raw = { ...mutation(url, 'POST'), body: '{not json' };
  expect((await fetch(flag, raw)).status).toBe(400);
  const oversized = mutation(url, 'POST', { flagged: true, pad: 'x'.repeat(2000) });
  expect((await fetch(flag, oversized)).status).toBeGreaterThanOrEqual(400);
  expect(repository.getById('signed')?.flagged).toBe(false);

  const missing = await fetch(
    `${url}/api/requests/missing/flag`,
    mutation(url, 'POST', { flagged: true }),
  );
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ ok: false, error: { code: 'REQUEST_NOT_FOUND' } });
});

it('does not change flags for other methods on the flag route', async () => {
  const { url, repository } = await setup();
  const flag = `${url}/api/requests/signed/flag`;
  for (const method of ['GET', 'DELETE', 'PUT', 'PATCH']) {
    const init = method === 'GET' ? {} : mutation(url, method, { flagged: true });
    expect((await fetch(flag, init)).status).toBeGreaterThanOrEqual(400);
  }
  expect(repository.getById('signed')?.flagged).toBe(false);
});

async function openFlagPanel(url: string, id = 'signed') {
  const opened = await openDashboard(url);
  // happy-dom sends no Origin header, which the dashboard's same-origin check requires.
  Object.defineProperty(opened.document.defaultView, 'fetch', {
    value: (input: string, init: RequestInit = {}) =>
      fetch(new URL(input, url), {
        ...(init.method === undefined ? {} : { method: init.method }),
        ...(init.body === undefined ? {} : { body: init.body }),
        headers: { ...(init.headers as Record<string, string>), Origin: url },
      }),
  });
  await expect.poll(() => opened.button(`[data-id="${id}"]`)).not.toBeNull();
  opened.button(`[data-id="${id}"]`)?.click();
  await expect.poll(() => text(opened.document, '#detail-headline')).toBeTruthy();
  opened.button('#ask-agent')?.click();
  const flag = () => opened.document.querySelector<HTMLInputElement>('#agent-flag');
  return { ...opened, flag };
}

it('offers an unchecked, labelled flag checkbox inside the agent panel', async () => {
  const { url } = await setup();
  const { document, flag } = await openFlagPanel(url);
  const checkbox = flag();
  expect(checkbox?.type).toBe('checkbox');
  expect(checkbox?.checked).toBe(false);
  expect(checkbox?.closest('#agent-panel')).not.toBeNull();
  expect(checkbox?.closest('label')?.textContent.trim()).toBe('Flag this request for my agent');
  expect(document.querySelector('#agent-panel [role="checkbox"]')).toBeNull();
});

it('flags and unflags the open capture when the checkbox changes', async () => {
  const { url, repository } = await setup();
  const { flag } = await openFlagPanel(url);
  const checkbox = flag();
  if (!checkbox) throw new Error('Expected the flag checkbox.');
  checkbox.click();
  await expect.poll(() => repository.getById('signed')?.flagged).toBe(true);
  await expect.poll(() => checkbox.disabled).toBe(false);
  expect(checkbox.checked).toBe(true);
  checkbox.click();
  await expect.poll(() => repository.getById('signed')?.flagged).toBe(false);
  expect(checkbox.checked).toBe(false);
});

it('shows each capture its own saved flag state', async () => {
  const { url, repository } = await setup();
  repository.insert(
    requestRecord({ id: 'other', responseStatus: 500, timestamp: Date.now() + 10 }),
  );
  repository.setFlagged('signed', true);
  const { button, flag } = await openFlagPanel(url, 'signed');
  await expect.poll(() => flag()?.checked).toBe(true);
  button('[data-id="other"]')?.click();
  await expect.poll(() => flag()?.checked).toBe(false);
  button('[data-id="signed"]')?.click();
  await expect.poll(() => flag()?.checked).toBe(true);
});

it('restores the checkbox and explains when flagging fails', async () => {
  const { url, repository } = await setup();
  const { document, flag } = await openFlagPanel(url);
  const checkbox = flag();
  if (!checkbox) throw new Error('Expected the flag checkbox.');
  repository.deleteAll();
  checkbox.click();
  await expect
    .poll(() => document.getElementById('inspect-message')?.textContent)
    .toBe('Could not update the flag. Try again.');
  expect(checkbox.checked).toBe(false);
  expect(checkbox.disabled).toBe(false);
});

it('ignores a second change while a flag request is in flight and keeps focus', async () => {
  const { url, repository } = await setup();
  const { flag } = await openFlagPanel(url);
  const checkbox = flag();
  if (!checkbox) throw new Error('Expected the flag checkbox.');
  checkbox.click();
  expect(checkbox.getAttribute('aria-busy')).toBe('true');
  expect(checkbox.disabled).toBe(false);
  checkbox.click();
  await expect.poll(() => checkbox.getAttribute('aria-busy')).toBeNull();
  expect(repository.getById('signed')?.flagged).toBe(true);
  expect(checkbox.checked).toBe(true);
});

it('shows the saved state and clears an old error after a successful flag', async () => {
  const { url, repository } = await setup();
  const { document, flag } = await openFlagPanel(url);
  const checkbox = flag();
  if (!checkbox) throw new Error('Expected the flag checkbox.');
  const message = document.querySelector<HTMLElement>('#inspect-message');
  if (!message) throw new Error('Expected the message area.');
  message.textContent = 'Could not update the flag. Try again.';
  message.hidden = false;
  checkbox.click();
  // A reload of the capture from before the write must not leave the box unchecked.
  checkbox.checked = false;
  await expect.poll(() => repository.getById('signed')?.flagged).toBe(true);
  await expect.poll(() => checkbox.checked).toBe(true);
  expect(message.textContent).toBe('');
  expect(message.hidden).toBe(true);
});

const stopHeaders = { 'X-Kera-Confirm': 'stop' };

it('lists registered Kera processes and marks this one', async () => {
  const { url, dir } = await setup({ runtime: { stopSelf: vi.fn() } });
  const response = await fetch(`${url}/api/instances`);
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toContain(dir);
  expect(text).not.toMatch(/"(dataDir|key)"/);
  const { instances } = z
    .object({
      instances: z.array(
        z.object({
          pid: z.number(),
          mode: z.string(),
          dashboardUrl: z.string().nullable(),
          current: z.boolean(),
        }),
      ),
    })
    .parse(JSON.parse(text));
  expect(instances).toEqual([{ pid: process.pid, mode: 'ui', dashboardUrl: url, current: true }]);
});

it('stops its own process only after replying', async () => {
  const stopSelf = vi.fn();
  const { url } = await setup({ runtime: { stopSelf } });
  const response = await fetch(
    `${url}/api/instances/${String(process.pid)}/stop`,
    mutation(url, 'POST', { confirm: true }, stopHeaders),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, state: 'stopping', current: true });
  await vi.waitFor(() => {
    expect(stopSelf).toHaveBeenCalledTimes(1);
  });
});

it('requires the stop confirmation header and body', async () => {
  const stopSelf = vi.fn();
  const { url } = await setup({ runtime: { stopSelf } });
  const stop = `${url}/api/instances/${String(process.pid)}/stop`;
  const statuses = [
    (await fetch(stop, mutation(url, 'POST', { confirm: true }))).status,
    (await fetch(stop, mutation(url, 'POST', {}, stopHeaders))).status,
    (await fetch(stop, mutation(url, 'POST', { confirm: true, extra: 1 }, stopHeaders))).status,
    (await fetch(stop, { ...mutation(url, 'POST', {}, stopHeaders), body: '{' })).status,
  ];
  expect(statuses).toEqual([400, 400, 400, 400]);
  expect(stopSelf).not.toHaveBeenCalled();
});

it('rejects instance routes from other origins, hosts or without the UI header', async () => {
  const stopSelf = vi.fn();
  const { url } = await setup({ runtime: { stopSelf } });
  const stop = `${url}/api/instances/${String(process.pid)}/stop`;
  const body = JSON.stringify({ confirm: true });
  const statuses = [
    (await fetch(stop, mutation('https://example.test', 'POST', { confirm: true }, stopHeaders)))
      .status,
    (await fetch(stop, { method: 'POST', headers: { 'X-Kera-UI': '1', ...stopHeaders }, body }))
      .status,
    (await fetch(stop, { method: 'POST', headers: { Origin: url, ...stopHeaders }, body })).status,
    (
      await fetch(
        stop,
        mutation(url.replace(host, 'localhost'), 'POST', { confirm: true }, stopHeaders),
      )
    ).status,
  ];
  expect(statuses).toEqual([403, 403, 403, 403]);
  const foreign = await new Promise<number | undefined>((resolve, reject) => {
    get(`${url}/api/instances`, { headers: { Host: 'attacker.test' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  expect(foreign).toBe(403);
  expect(stopSelf).not.toHaveBeenCalled();
});

it('answers 404 for a PID that is not a live registry entry', async () => {
  const stopSelf = vi.fn();
  const { url } = await setup({ runtime: { stopSelf } });
  const child = (await import('node:child_process')).spawn(
    process.execPath,
    ['-e', 'setInterval(()=>{},1000)'],
    { stdio: 'ignore' },
  );
  cleanup.push(() => {
    child.kill();
  });
  const stop = (pid: string) =>
    fetch(
      `${url}/api/instances/${pid}/stop`,
      mutation(url, 'POST', { confirm: true }, stopHeaders),
    );
  const missing = await stop(String(child.pid));
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({
    ok: false,
    error: {
      code: 'INSTANCE_NOT_FOUND',
      message: 'No responding Kera process has that PID. Check kera status.',
    },
  });
  expect(child.exitCode).toBeNull();
  expect(() => process.kill(child.pid ?? 0, 0)).not.toThrow();
  for (const pid of ['0', '-1', 'abc', '99999999999']) expect((await stop(pid)).status).toBe(400);
  expect(stopSelf).not.toHaveBeenCalled();
});

it('hides instance routes without runtime settings', async () => {
  const { url } = await setup();
  expect((await fetch(`${url}/api/instances`)).status).toBe(404);
  expect(
    (
      await fetch(
        `${url}/api/instances/${String(process.pid)}/stop`,
        mutation(url, 'POST', { confirm: true }, stopHeaders),
      )
    ).status,
  ).toBe(404);
});

it('reports the flagged count with the request list', async () => {
  const { url } = await setup();
  const count = async () =>
    z.object({ flagged: z.number() }).parse(await (await fetch(`${url}/api/requests`)).json())
      .flagged;
  expect(await count()).toBe(0);
  await fetch(`${url}/api/requests/signed/flag`, mutation(url, 'POST', { flagged: true }));
  expect(await count()).toBe(1);
});

function allowLocalOrigin(window: object, url: string) {
  const calls: string[] = [];
  const stubs: { post?: Response } = {};
  // happy-dom sends no Origin header, which the dashboard's same-origin check requires.
  Object.defineProperty(window, 'fetch', {
    value: (input: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? 'GET'} ${input}`);
      if (init.method === 'POST' && stubs.post) return Promise.resolve(stubs.post);
      return fetch(new URL(input, url), {
        ...(init.method === undefined ? {} : { method: init.method }),
        ...(init.body === undefined ? {} : { body: init.body }),
        headers: { ...(init.headers as Record<string, string>), Origin: url },
      });
    },
  });
  return { calls, stubs };
}

async function openSession(options: Parameters<typeof setup>[0] = {}) {
  const { url, ...rest } = await setup({ context: headerContext, ...options });
  const opened = await openDashboard(url);
  const window = opened.document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const confirm = vi.fn(() => true);
  Object.defineProperty(window, 'confirm', { value: confirm });
  const { calls, stubs } = allowLocalOrigin(window, url);
  const rows = () =>
    [...opened.document.querySelectorAll('#running-list .running-row')].map((row) =>
      row.textContent.replace(/\s+/g, ' ').trim(),
    );
  return { ...opened, ...rest, url, confirm, calls, stubs, rows };
}

it('lists running processes when the Session panel opens', async () => {
  const { button, document, calls, rows } = await openSession({
    runtime: { stopSelf: vi.fn() },
  });
  expect(calls.filter((call) => call.includes('/api/instances'))).toEqual([]);
  button('#session-button')?.click();
  await expect.poll(() => rows().length).toBe(1);
  expect(rows()[0]).toContain('Dashboard (this page)');
  expect(rows()[0]).toContain('http://127.0.0.1:');
  expect(document.querySelector<HTMLElement>('#session-running')?.hidden).toBe(false);
  expect(button('#running-list button[aria-label="Stop Dashboard"]')).not.toBeNull();
  expect(calls.filter((call) => call.includes('/api/instances'))).toEqual(['GET /api/instances']);
});

it('asks before stopping and refreshes the list', async () => {
  const { button, calls, confirm, rows } = await openSession({ runtime: { stopSelf: vi.fn() } });
  button('#session-button')?.click();
  await expect.poll(() => rows().length).toBe(1);
  confirm.mockReturnValueOnce(false);
  button('#running-list button')?.click();
  expect(confirm).toHaveBeenCalledWith('Stop this Kera process? This page stops working.');
  expect(calls.some((call) => call.startsWith('POST'))).toBe(false);
});

it('warns that stopping the MCP server removes the editor tools', async () => {
  const { url, dir } = await setup({ runtime: { stopSelf: vi.fn() } });
  const mcp = await registerRuntimeInstance(
    dir,
    { mode: 'mcp', listenHost: host, listenPort: 4999 },
    vi.fn(),
  );
  cleanup.push(() => mcp.close());
  const { document, button } = await openDashboard(url);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const confirm = vi.fn(() => false);
  Object.defineProperty(window, 'confirm', { value: confirm });
  allowLocalOrigin(window, url);
  button('#session-button')?.click();
  await expect.poll(() => document.querySelectorAll('#running-list .running-row').length).toBe(2);
  button('#running-list button[aria-label="Stop MCP server"]')?.click();
  expect(confirm).toHaveBeenCalledWith(
    'Stop the MCP server? Your editor loses its Kera tools until it restarts the server.',
  );
});

it('shows that Kera stopped after stopping this pages process', async () => {
  const stopSelf = vi.fn();
  const { button, document, rows } = await openSession({ runtime: { stopSelf } });
  button('#session-button')?.click();
  await expect.poll(() => rows().length).toBe(1);
  button('#running-list button')?.click();
  const text = 'Kera stopped. Start it again with kera listen or kera ui.';
  await expect.poll(() => document.querySelector('#session-panel')?.textContent).toBe(text);
  expect(document.querySelector('#announcement')?.textContent).toContain(text);
  await vi.waitFor(() => {
    expect(stopSelf).toHaveBeenCalledTimes(1);
  });
});

it('explains a stop that timed out and keeps the row', async () => {
  const { button, document, stubs, rows } = await openSession({
    runtime: { stopSelf: vi.fn() },
  });
  button('#session-button')?.click();
  await expect.poll(() => rows().length).toBe(1);
  stubs.post = Response.json(
    { ok: false, error: { code: 'STOP_TIMEOUT', message: 'ignored' } },
    { status: 504 },
  );
  button('#running-list button')?.click();
  await expect
    .poll(() => document.querySelector('#announcement')?.textContent)
    .toContain('Kera asked it to stop, but it is still shutting down. Check kera status.');
  expect(rows()).toHaveLength(1);
  expect(button('#running-list button')?.disabled).toBe(false);
});

it('hides Running now without runtime support', async () => {
  const { button, document, calls } = await openSession();
  button('#session-button')?.click();
  await expect.poll(() => calls.length).toBeGreaterThan(0);
  await vi.waitFor(() => {
    expect(document.querySelector<HTMLElement>('#session-running')?.hidden).toBe(true);
  });
});

it('shows the flagged count', async () => {
  const { button, document, repository } = await openSession();
  const line = document.querySelector<HTMLElement>('#session-flagged');
  button('#session-button')?.click();
  expect(line?.hidden).toBe(true);
  repository.setFlagged('signed', true);
  repository.insert(requestRecord({ id: 'later', timestamp: Date.now() + 5 }));
  await expect.poll(() => line?.hidden).toBe(false);
  expect(line?.textContent).toBe('1 flagged for your agent');
});

function fakeTunnelControl(state: ReturnType<RuntimeTunnelControl['state']> = 'idle') {
  const calls: string[] = [];
  const control: RuntimeTunnelControl & { current: typeof state } = {
    current: state,
    state: () => control.current,
    start: () => calls.push('start'),
    stop: () => calls.push('stop'),
  };
  return { control, calls };
}

const tunnelHeaders = { 'X-Kera-Confirm': 'public' };
const tunnelStatus = z.object({
  available: z.boolean(),
  state: z.enum(['off', 'starting', 'on', 'failed']),
  url: z.string().nullable(),
});

it('reports tunnel state through the dashboard', async () => {
  const { control } = fakeTunnelControl();
  const { url, registration } = await setup({ runtime: { stopSelf: vi.fn(), tunnel: control } });
  const read = async () => tunnelStatus.parse(await (await fetch(`${url}/api/tunnel`)).json());
  expect(await read()).toEqual({ available: true, state: 'off', url: null });
  control.current = 'starting';
  expect((await read()).state).toBe('starting');
  control.current = 'failed';
  expect((await read()).state).toBe('failed');
  control.current = 'active';
  registration?.updateTunnelUrl('https://fixture.trycloudflare.com');
  expect(await read()).toEqual({
    available: true,
    state: 'on',
    url: 'https://fixture.trycloudflare.com',
  });
});

it('starts and stops the tunnel from the dashboard', async () => {
  const { control, calls } = fakeTunnelControl();
  const { url } = await setup({ runtime: { stopSelf: vi.fn(), tunnel: control } });
  const post = (enabled: boolean, headers = {}) =>
    fetch(`${url}/api/tunnel`, mutation(url, 'POST', { enabled }, headers));
  const on = await post(true, tunnelHeaders);
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual({ ok: true });
  expect((await post(false)).status).toBe(200);
  await vi.waitFor(() => {
    expect(calls).toEqual(['start', 'stop']);
  });
});

it('requires confirmation to turn the public URL on', async () => {
  const { control, calls } = fakeTunnelControl();
  const { url } = await setup({ runtime: { stopSelf: vi.fn(), tunnel: control } });
  const tunnel = `${url}/api/tunnel`;
  const statuses = [
    (await fetch(tunnel, mutation(url, 'POST', { enabled: true }))).status,
    (await fetch(tunnel, mutation(url, 'POST', {}, tunnelHeaders))).status,
    (await fetch(tunnel, mutation(url, 'POST', { enabled: true, extra: 1 }, tunnelHeaders))).status,
    (await fetch(tunnel, { ...mutation(url, 'POST', {}, tunnelHeaders), body: '{' })).status,
  ];
  expect(statuses).toEqual([400, 400, 400, 400]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls).toEqual([]);
});

it('rejects tunnel routes from other origins, hosts or without the UI header', async () => {
  const { control, calls } = fakeTunnelControl();
  const { url } = await setup({ runtime: { stopSelf: vi.fn(), tunnel: control } });
  const body = JSON.stringify({ enabled: true });
  const tunnel = `${url}/api/tunnel`;
  const statuses = [
    (
      await fetch(
        tunnel,
        mutation('https://example.test', 'POST', { enabled: true }, tunnelHeaders),
      )
    ).status,
    (await fetch(tunnel, { method: 'POST', headers: { 'X-Kera-UI': '1', ...tunnelHeaders }, body }))
      .status,
    (await fetch(tunnel, { method: 'POST', headers: { Origin: url, ...tunnelHeaders }, body }))
      .status,
    (
      await fetch(
        tunnel,
        mutation(url.replace(host, 'localhost'), 'POST', { enabled: true }, tunnelHeaders),
      )
    ).status,
  ];
  expect(statuses).toEqual([403, 403, 403, 403]);
  const foreign = await new Promise<number | undefined>((resolve, reject) => {
    get(tunnel, { headers: { Host: 'attacker.test' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  expect(foreign).toBe(403);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(calls).toEqual([]);
});

it('hides the switch when no single proxy owns a tunnel', async () => {
  const none = await setup({ runtime: { stopSelf: vi.fn() } });
  expect(tunnelStatus.parse(await (await fetch(`${none.url}/api/tunnel`)).json())).toEqual({
    available: false,
    state: 'off',
    url: null,
  });
  const { control, calls } = fakeTunnelControl();
  const two = await setup({ runtime: { stopSelf: vi.fn(), tunnel: control } });
  const second = await registerRuntimeInstance(
    two.dir,
    { mode: 'listen', listenHost: host, listenPort: 4101 },
    vi.fn(),
    fakeTunnelControl().control,
  );
  cleanup.push(() => second.close());
  expect(tunnelStatus.parse(await (await fetch(`${two.url}/api/tunnel`)).json()).available).toBe(
    false,
  );
  for (const { url } of [none, two]) {
    const response = await fetch(
      `${url}/api/tunnel`,
      mutation(url, 'POST', { enabled: true }, tunnelHeaders),
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: 'TUNNEL_UNAVAILABLE' },
    });
  }
  expect(calls).toEqual([]);
});

it('hides tunnel routes without runtime settings', async () => {
  const { url } = await setup();
  expect((await fetch(`${url}/api/tunnel`)).status).toBe(404);
  expect(
    (await fetch(`${url}/api/tunnel`, mutation(url, 'POST', { enabled: true }, tunnelHeaders)))
      .status,
  ).toBe(404);
});

async function openTunnelDashboard(withTunnel = true) {
  const { control, calls: controlCalls } = fakeTunnelControl();
  const { url, registration, repository } = await setup({
    context: headerContext,
    runtime: { stopSelf: vi.fn(), ...(withTunnel ? { tunnel: control } : {}) },
  });
  const opened = await openDashboard(url);
  const window = opened.document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const confirm = vi.fn(() => true);
  Object.defineProperty(window, 'confirm', { value: confirm });
  const { calls } = allowLocalOrigin(window, url);
  const publicSwitch = () =>
    opened.document.querySelector<HTMLButtonElement>('#address-pill [role=switch]');
  const turnOn = (publicUrl: string) => {
    control.current = 'active';
    registration?.updateTunnelUrl(publicUrl);
  };
  const turnOff = () => {
    control.current = 'idle';
    registration?.updateTunnelUrl(null);
  };
  return {
    ...opened,
    control,
    controlCalls,
    confirm,
    calls,
    publicSwitch,
    turnOn,
    turnOff,
    repository,
  };
}

const confirmText = 'Anyone with the link can call every route of your app through Kera.';

it('shows a Public URL switch only when a tunnel can be controlled', async () => {
  const { publicSwitch } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()?.getAttribute('aria-checked')).toBe('false');
  expect(publicSwitch()?.getAttribute('aria-label')).toBe('Public URL');
  const without = await openTunnelDashboard(false);
  await expect.poll(() => without.document.querySelector('#address-pill code')).not.toBeNull();
  expect(without.publicSwitch()).toBeNull();
});

it('asks before turning the public URL on', async () => {
  const { publicSwitch, confirm, calls, controlCalls } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  confirm.mockReturnValueOnce(false);
  publicSwitch()?.click();
  expect(confirm).toHaveBeenCalledWith(confirmText);
  expect(calls.some((call) => call.startsWith('POST /api/tunnel'))).toBe(false);
  publicSwitch()?.click();
  await vi.waitFor(() => {
    expect(controlCalls).toEqual(['start']);
  });
});

it('shows Starting… then the public URL and a warning bar', async () => {
  const { publicSwitch, control, turnOn, document } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  publicSwitch()?.click();
  await expect.poll(() => publicSwitch()?.textContent).toContain('Starting…');
  expect(publicSwitch()?.getAttribute('aria-busy')).toBe('true');
  expect(publicSwitch()?.getAttribute('aria-busy')).toBe('true');
  control.current = 'starting';
  turnOn('https://switch.trycloudflare.com');
  const pill = document.querySelector<HTMLElement>('#address-pill');
  await expect.poll(() => pill?.getAttribute('data-reach'), { timeout: 4000 }).toBe('public');
  expect(pill?.textContent).toContain('https://switch.trycloudflare.com');
  expect(publicSwitch()?.getAttribute('aria-checked')).toBe('true');
  const bar = document.querySelector<HTMLElement>('#tunnel-warning');
  expect(bar?.hidden).toBe(false);
  expect(bar?.querySelector('strong')?.textContent).toBe('Public URL is on');
  expect(bar?.querySelector('code')?.textContent).toBe('https://switch.trycloudflare.com');
  expect(bar?.querySelector('.tunnel-warning-note')?.textContent).toBe(
    "Anyone with the link can call every route of your app. Paste the URL plus your route, such as /webhooks/stripe, into your provider's webhook settings.",
  );
  expect(bar?.querySelector('button')?.textContent).toBe('Turn off');
});

it('turns the public URL off from the warning bar', async () => {
  const { control, turnOn, turnOff, document, controlCalls, calls, confirm, publicSwitch } =
    await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  publicSwitch()?.click();
  confirm.mockClear();
  control.current = 'starting';
  turnOn('https://switch.trycloudflare.com');
  const bar = document.querySelector<HTMLElement>('#tunnel-warning');
  await expect.poll(() => bar?.hidden, { timeout: 4000 }).toBe(false);
  bar?.querySelector('button')?.click();
  await vi.waitFor(() => {
    expect(controlCalls).toEqual(['start', 'stop']);
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(calls.filter((call) => call === 'POST /api/tunnel')).toHaveLength(2);
  turnOff();
  await expect.poll(() => bar?.hidden, { timeout: 4000 }).toBe(true);
  expect(publicSwitch()?.getAttribute('aria-checked')).toBe('false');
}, 15_000);

it('keeps keyboard focus on the Public URL switch while its state changes', async () => {
  const { publicSwitch, control, turnOn, document } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  publicSwitch()?.click();
  publicSwitch()?.focus();
  control.current = 'starting';
  await expect
    .poll(() => publicSwitch()?.getAttribute('aria-busy'), { timeout: 4000 })
    .toBe('true');
  expect(document.activeElement).toBe(publicSwitch());
  turnOn('https://switch.trycloudflare.com');
  await expect
    .poll(() => publicSwitch()?.getAttribute('aria-checked'), { timeout: 4000 })
    .toBe('true');
  expect(document.activeElement).toBe(publicSwitch());
}, 15_000);

it('explains a failed public URL start', async () => {
  const { publicSwitch, control, document } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  publicSwitch()?.click();
  control.current = 'failed';
  await expect
    .poll(() => document.querySelector('#announcement')?.textContent, { timeout: 4000 })
    .toContain('Public URL could not start. Check the kera listen output.');
  expect(publicSwitch()?.getAttribute('aria-checked')).toBe('false');
  expect(publicSwitch()?.disabled).toBe(false);
});

it('does not poll the tunnel when nothing is starting', async () => {
  const { publicSwitch, calls } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  const polls = () => calls.filter((call) => call === 'GET /api/tunnel').length;
  const before = polls();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(polls()).toBe(before);
});

it('offers Turn on public URL on the first-run screen', async () => {
  const { control, calls: controlCalls } = fakeTunnelControl();
  const { url } = await setup({
    seed: false,
    context: headerContext,
    runtime: { stopSelf: vi.fn(), tunnel: control },
  });
  const { document } = await openDashboard(url);
  const window = document.defaultView;
  if (!window) throw new Error('Expected a window.');
  const confirm = vi.fn(() => false);
  Object.defineProperty(window, 'confirm', { value: confirm });
  const { calls } = allowLocalOrigin(window, url);
  const turnOn = () =>
    document.querySelector<HTMLButtonElement>('[data-step-card="services"] [data-turn-on]');
  await expect.poll(() => turnOn()?.textContent).toBe('Turn on public URL');
  expect(document.querySelector('[data-step-card="services"]')?.textContent).toContain(
    'kera listen 3000 --tunnel',
  );
  turnOn()?.click();
  expect(confirm).toHaveBeenCalledWith(confirmText);
  expect(calls.some((call) => call.startsWith('POST /api/tunnel'))).toBe(false);
  confirm.mockReturnValueOnce(true);
  turnOn()?.click();
  await vi.waitFor(() => {
    expect(controlCalls).toEqual(['start']);
  });
  await expect.poll(() => turnOn()?.textContent).toBe('Starting…');
  expect(turnOn()?.disabled).toBe(true);
});

it('keeps the first-run command alternative without tunnel support', async () => {
  const { url } = await setup({ seed: false, context: headerContext });
  const { document } = await openDashboard(url);
  await expect
    .poll(() => document.querySelector('[data-step-card="services"]')?.textContent)
    .toContain('kera listen 3000 --tunnel');
  expect(document.querySelector('[data-turn-on]')).toBeNull();
});

it('shows the Public URL switch on a standalone dashboard without a proxy or target', async () => {
  const { control } = fakeTunnelControl();
  const { url } = await setup({
    context: { ...headerContext, proxyAddress: null, targetUrl: null },
    runtime: { stopSelf: vi.fn(), tunnel: control },
  });
  const { document } = await openDashboard(url);
  const pill = document.querySelector<HTMLElement>('#address-pill');
  await expect
    .poll(() => document.querySelector('#address-pill [role=switch]')?.getAttribute('aria-checked'))
    .toBe('false');
  expect(pill?.hidden).toBe(false);
});

it('keeps the warning bar and its Turn off button when new captures arrive', async () => {
  const { turnOn, document, publicSwitch, repository } = await openTunnelDashboard();
  await expect.poll(() => publicSwitch()).not.toBeNull();
  publicSwitch()?.click();
  turnOn('https://switch.trycloudflare.com');
  const bar = document.querySelector<HTMLElement>('#tunnel-warning');
  await expect.poll(() => bar?.hidden, { timeout: 4000 }).toBe(false);
  const turnOff = bar?.querySelector('button');
  const rows = () => document.querySelectorAll('#request-list .request-row').length;
  const before = rows();
  repository.insert(requestRecord({ id: 'while-public', timestamp: Date.now() + 10 }));
  await expect.poll(rows, { timeout: 4000 }).toBeGreaterThan(before);
  expect(bar?.querySelector('button')).toBe(turnOff);
});
