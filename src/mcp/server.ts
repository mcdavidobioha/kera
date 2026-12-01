import type { Server as HttpServer } from 'node:http';
import { finished } from 'node:stream/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { parseStartupArguments } from '../config/arguments.js';
import { loadConfig } from '../config/config.js';
import { openDatabase } from '../core/db/database.js';
import { RequestRepository } from '../core/db/request-repository.js';
import { startProxyServer } from '../core/proxy/proxy-server.js';
import { KeraService } from '../core/services/kera-service.js';
import { CloudflaredTunnel } from '../core/tunnel/cloudflared-tunnel.js';
import { clearTrafficTool } from './tools/clear-traffic.js';
import { diffPayloadsTool } from './tools/diff-payloads.js';
import { getTunnelUrlTool } from './tools/get-tunnel-url.js';
import { inspectRequestTool } from './tools/inspect-request.js';
import { listRequestsTool } from './tools/list-requests.js';
import { replayRequestTool } from './tools/replay-request.js';
import { toolError, toolResult } from './tools/tool.js';

function createMcpServer(service: KeraService, version: string) {
  const tools = [
    listRequestsTool(service),
    inspectRequestTool(service),
    replayRequestTool(service),
    diffPayloadsTool(service),
    clearTrafficTool(service),
    getTunnelUrlTool(service),
  ];
  const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
  // Use the low-level handler so argument validation errors never echo caller input.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const server = new Server({ name: 'kera', version }, { capabilities: { tools: {} } });
  const pending = new Set<Promise<CallToolResult>>();
  let closing = false;

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map((tool) => tool.definition),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    if (closing || signal.aborted) {
      return toolResult(
        toolError('CALL_CANCELLED', 'This tool call was cancelled before it started.'),
      );
    }
    const tool = byName.get(params.name);
    if (!tool) return toolResult(toolError('UNKNOWN_TOOL', 'Use tools/list to find a Kera tool.'));
    const call = tool.call(params.arguments);
    pending.add(call);
    try {
      return await call;
    } finally {
      pending.delete(call);
    }
  });

  return {
    server,
    async close() {
      closing = true;
      try {
        await server.close();
      } finally {
        await Promise.allSettled(pending);
      }
    },
  };
}

function closeProxy(proxy: HttpServer): Promise<void> {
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

async function drainStdout(): Promise<void> {
  const stdout = process.stdout;
  if (stdout.writableLength === 0) return;
  const flushed = finished(stdout, {
    readable: false,
    cleanup: true,
    signal: AbortSignal.timeout(1000),
  });
  stdout.end();
  try {
    await flushed;
  } catch {
    // Cleanup is complete. A stalled client must not hold this CLI process open.
    console.error('Kera could not flush queued stdout replies. Check the MCP client connection.');
    process.exit();
  }
}

export async function runMcp(args: string[], version: string): Promise<void> {
  let database: ReturnType<typeof openDatabase> | undefined;
  let proxy: HttpServer | undefined;
  let mcp: ReturnType<typeof createMcpServer> | undefined;
  let tunnel: CloudflaredTunnel | undefined;
  const shutdown = new AbortController();
  const stopped = new Promise<void>((resolve) => {
    shutdown.signal.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    );
  });
  function stop() {
    shutdown.abort();
  }
  function isStopping() {
    return shutdown.signal.aborted;
  }
  function ioError() {
    console.error('Kera stdio is unavailable. Check the MCP client connection.');
    stop();
  }
  process.on('SIGINT', stop).on('SIGTERM', stop);
  process.stdin.once('end', stop).once('close', stop).on('error', ioError);
  process.stdout.on('error', ioError);

  let startupIssue = 'Check the startup flags in docs/CONFIGURATION.md.';
  try {
    const options = parseStartupArguments(args);
    startupIssue = 'Check KERA_* settings, --target, and the data directory permissions.';
    const config = await loadConfig(options);
    if (isStopping()) return;
    startupIssue =
      'Check that the data directory is private and writable and the SQLite database is readable.';
    database = openDatabase(config.dataDir);
    const repository = new RequestRepository(database, config.maxStoredRequests);
    startupIssue = 'Check --host and --port, or stop the process using the port.';
    proxy = await startProxyServer(config, repository);
    if (isStopping()) return;

    if (config.tunnel) {
      const provider = new CloudflaredTunnel();
      tunnel = provider;
      void provider.start(config.listenPort).catch(() => {
        if (!isStopping() && provider.getStatus().state !== 'failed') {
          console.error('Kera could not start cloudflared. Check its installation and PATH.');
        }
      });
    }

    startupIssue = 'Check the MCP client stdio configuration.';
    mcp = createMcpServer(new KeraService(repository, config, tunnel), version);
    mcp.server.onclose = stop;
    mcp.server.onerror = () => {
      console.error('Kera received invalid MCP framing or could not send an MCP response.');
    };
    await mcp.server.connect(new StdioServerTransport());
    if (config.logLevel === 'info' || config.logLevel === 'debug') {
      console.error('Kera MCP server is ready.');
    }
    await stopped;
  } catch {
    console.error(`Kera could not start. ${startupIssue}`);
    process.exitCode = 1;
  } finally {
    const closed = await Promise.allSettled([
      tunnel?.close(),
      mcp?.close(),
      proxy && closeProxy(proxy),
    ]);
    try {
      database?.close();
      if (closed.some((result) => result.status === 'rejected')) {
        console.error('Kera could not fully close its tunnel, MCP transport, or HTTP listener.');
        process.exitCode = 1;
      }
    } catch {
      console.error('Kera could not close the SQLite database.');
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', stop).off('SIGTERM', stop);
      process.stdin.off('end', stop).off('close', stop).off('error', ioError);
      await drainStdout();
      process.stdout.off('error', ioError);
    }
  }
}
