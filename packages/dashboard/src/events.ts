import type { ServerResponse } from 'node:http';
import type { KeraService } from '@kera-internal/core';
import type { DashboardContext } from './index.js';

const pollIntervalMs = 250;
const maxClients = 32;

export function trafficEvents(service: KeraService, context: DashboardContext) {
  const clients = new Set<ServerResponse>();
  let timer: NodeJS.Timeout | undefined;
  let pendingRefresh: NodeJS.Immediate | undefined;
  let unsubscribe: (() => void) | undefined;
  let version: string | undefined;
  let previous = new Set<string>();
  let lastWrite = 0;
  let failed = false;
  let tunnelUrl: string | null = null;

  function currentTunnelUrl() {
    const status = service.getTunnelStatus();
    return status.state === 'active' ? status.url : null;
  }

  function publish(message: string) {
    lastWrite = Date.now();
    for (const client of clients) {
      // A stalled client can reconnect and take a fresh snapshot instead of buffering forever.
      if (client.writableNeedDrain) client.destroy();
      else client.write(message);
    }
  }

  function refreshTraffic() {
    try {
      const nextVersion = service.getTrafficVersion();
      if (nextVersion === undefined || version !== nextVersion) {
        const current = service.listRequests({ limit: 1000 });
        const added = current.filter(({ id }) => !previous.has(id)).reverse();
        const next = new Set(current.map(({ id }) => id));
        if (version !== nextVersion || added.length || [...previous].some((id) => !next.has(id))) {
          publish(
            `event: traffic\ndata: ${JSON.stringify({
              captures: added.filter(({ replayedFromId }) => replayedFromId === null),
              replays: added.filter(({ replayedFromId }) => replayedFromId !== null),
            })}\n\n`,
          );
        }
        previous = next;
        version = nextVersion;
      }
      failed = false;
    } catch {
      if (!failed) console.error('Kera dashboard could not read live traffic from SQLite.');
      failed = true;
    }
  }

  function scheduleRefresh() {
    // Batch commits without querying the store on the capture write path.
    pendingRefresh ??= setImmediate(() => {
      pendingRefresh = undefined;
      refreshTraffic();
    });
  }

  function poll() {
    const url = currentTunnelUrl();
    if (url !== tunnelUrl) {
      tunnelUrl = url;
      publish(`event: tunnel\ndata: ${JSON.stringify({ url })}\n\n`);
    }
    refreshTraffic();
    if (Date.now() - lastWrite >= 15_000) publish(': heartbeat\n\n');
  }

  function stopWatching() {
    clearInterval(timer);
    clearImmediate(pendingRefresh);
    pendingRefresh = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
  }

  return {
    connect(response: ServerResponse): boolean {
      if (clients.size >= maxClients) return false;
      if (clients.size === 0) {
        tunnelUrl = currentTunnelUrl();
        version = service.getTrafficVersion();
        previous = new Set(service.listRequests({ limit: 1000 }).map(({ id }) => id));
        unsubscribe = service.subscribeToCaptures(scheduleRefresh);
        timer = setInterval(poll, pollIntervalMs);
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      response.write(
        `retry: 1000\nevent: ready\ndata: ${JSON.stringify({ tunnelUrl, ...context })}\n\n`,
      );
      lastWrite = Date.now();
      clients.add(response);
      response.once('close', () => {
        clients.delete(response);
        if (clients.size === 0) stopWatching();
      });
      return true;
    },
    close() {
      stopWatching();
      for (const response of clients) response.end();
      clients.clear();
    },
  };
}
