import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { getRequestListener, RequestError, type HttpBindings } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { Hono } from 'hono';
import {
  isListenHost,
  parseTargetUrl,
  rejectSelfTarget,
  type KeraConfig,
} from '../config/config.js';
import type { RequestRepository } from '../db/request-repository.js';
import { forward } from './forwarding.js';
import { HOP_HEADER } from './http-headers.js';

export function closeProxy(proxy: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      proxy.closeAllConnections();
    }, 5000);
    proxy.close((error) => {
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve();
    });
  });
}

export async function startProxyServer(
  config: KeraConfig,
  repository: Pick<RequestRepository, 'insert'>,
  { upstreamTimeoutMs = 30_000 }: { upstreamTimeoutMs?: number } = {},
): Promise<Server> {
  const target = await validateProxyConfig(config, upstreamTimeoutMs);

  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use(async ({ env: { incoming, outgoing } }) => {
    await forward(incoming, outgoing, target, config, repository, upstreamTimeoutMs);
    return RESPONSE_ALREADY_SENT;
  });
  app.onError((_error, context) => {
    console.error('Kera could not handle an incoming HTTP request.');
    const { outgoing } = context.env;
    if (!outgoing.headersSent && !outgoing.destroyed) {
      outgoing.writeHead(500, { connection: 'close' }).end('Internal Server Error');
    } else {
      outgoing.destroy();
    }
    return RESPONSE_ALREADY_SENT;
  });
  const handleRequest = getRequestListener(app.fetch, {
    hostname: config.listenHost,
    overrideGlobalObjects: false,
    autoCleanupIncoming: false,
    errorHandler: (error) => {
      if (error instanceof RequestError) return new Response('Bad Request', { status: 400 });
      console.error('Kera could not dispatch an incoming HTTP request.');
      return new Response('Internal Server Error', { status: 500 });
    },
  });
  function dispatch(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    expectation?: 'continue' | 'unsupported',
  ): void {
    if (Object.hasOwn(incoming.headers, HOP_HEADER)) {
      outgoing.writeHead(508, { connection: 'close' }).end('Loop Detected');
      return;
    }
    if (expectation === 'unsupported') {
      outgoing.writeHead(417, { connection: 'close' }).end();
      return;
    }
    if (expectation === 'continue') outgoing.writeContinue();
    void handleRequest(incoming, outgoing).catch(() => {
      console.error('Kera could not dispatch an incoming HTTP request.');
      outgoing.destroy();
    });
  }

  const server = createServer(dispatch);
  // Keep Node's header byte limit, but don't silently discard fields by count.
  server.maxHeadersCount = 0;
  server.on('checkContinue', (incoming, outgoing) => {
    dispatch(incoming, outgoing, 'continue');
  });
  server.on('checkExpectation', (incoming, outgoing) => {
    dispatch(incoming, outgoing, 'unsupported');
  });

  const { listenHost, listenPort } = config;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ port: listenPort, host: listenHost }, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (cause) {
    const address = `${listenHost.includes(':') ? `[${listenHost}]` : listenHost}:${String(listenPort)}`;
    const inUse = cause instanceof Error && 'code' in cause && cause.code === 'EADDRINUSE';
    const message = inUse
      ? `Kera cannot listen on ${address}: address already in use (EADDRINUSE). Stop the other listener or change KERA_LISTEN_PORT.`
      : `Kera could not listen on ${address}. Check KERA_LISTEN_HOST, KERA_LISTEN_PORT, and local permissions.`;
    console.error(message);
    throw new Error(message, { cause });
  }
  server.on('error', () => {
    console.error('Kera HTTP listener encountered an error.');
  });
  return server;
}

async function validateProxyConfig(config: KeraConfig, timeoutMs: number): Promise<URL> {
  try {
    if (!isListenHost(config.listenHost)) {
      throw new Error('Set listenHost (KERA_LISTEN_HOST) to a valid hostname or IP address.');
    }
    if (!Number.isSafeInteger(config.maxBodyBytes) || config.maxBodyBytes < 1) {
      throw new Error('Set maxBodyBytes (KERA_MAX_BODY_BYTES) to a positive safe integer.');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1) {
      throw new Error('Set upstreamTimeoutMs to an integer from 1 to 2147483647.');
    }
    const target = parseTargetUrl(config.targetUrl);
    await rejectSelfTarget(config, target);
    return target;
  } catch (error) {
    console.error(
      'Kera could not start the HTTP listener:',
      error instanceof Error ? error.message : 'Invalid configuration.',
    );
    throw error;
  }
}
