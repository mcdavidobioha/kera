import type { Server as HttpServer } from 'node:http';
import { finished } from 'node:stream/promises';
import {
  closeProxy,
  CloudflaredTunnel,
  KeraService,
  loadConfig,
  openDatabase,
  registerRuntimeInstance,
  RequestRepository,
  signalRuntimeShutdown,
  startProxyServer,
} from '@kera-internal/core';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  isJSONRPCResultResponse,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { parseStartupArguments } from './arguments.js';
import { clearTrafficTool } from './tools/clear-traffic.js';
import { deleteRequestTool } from './tools/delete-request.js';
import { diffPayloadsTool } from './tools/diff-payloads.js';
import { exportRequestTool } from './tools/export-request.js';
import { getStatusTool } from './tools/get-status.js';
import { getTunnelUrlTool } from './tools/get-tunnel-url.js';
import { inspectRequestTool } from './tools/inspect-request.js';
import { listRequestsTool } from './tools/list-requests.js';
import { replayRequestTool } from './tools/replay-request.js';
import { stopServerTool } from './tools/stop-server.js';
import { toolError, toolResult } from './tools/tool.js';

function createMcpServer(
  service: KeraService,
  version: string,
  dataDir: string,
  selfShutdown: () => void,
) {
  const stopTool = stopServerTool(dataDir);
  const tools = [
    listRequestsTool(service),
    inspectRequestTool(service),
    replayRequestTool(service),
    diffPayloadsTool(service),
    exportRequestTool(service),
    deleteRequestTool(service),
    clearTrafficTool(service),
    getTunnelUrlTool(service),
    getStatusTool(dataDir),
    stopTool,
  ];
  const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
  // Use the low-level handler so argument validation errors never echo caller input.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const server = new Server({ name: 'kera', version }, { capabilities: { tools: {} } });
  const transport = new StdioServerTransport();
  const send = transport.send.bind(transport);
  transport.send = async (message) => {
    await send(message);
    if (!isJSONRPCResultResponse(message)) return;
    const result = message.result.structuredContent;
    if (
      typeof result === 'object' &&
      result !== null &&
      'selfShutdownScheduled' in result &&
      result.selfShutdownScheduled === true
    ) {
      setImmediate(selfShutdown);
    }
  };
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
    transport,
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
  let runtime: Awaited<ReturnType<typeof registerRuntimeInstance>> | undefined;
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

    startupIssue = 'Check that the Kera runtime registry directory is private and writable.';
    runtime = await registerRuntimeInstance(
      config.dataDir,
      {
        mode: 'mcp',
        listenHost: config.listenHost,
        listenPort: config.listenPort,
        targetUrl: config.targetUrl,
      },
      stop,
    );
    if (isStopping()) return;

    if (config.tunnel) {
      const provider = new CloudflaredTunnel(config.dataDir, (url) =>
        runtime?.updateTunnelUrl(url),
      );
      tunnel = provider;
      void provider.start(config.listenPort).catch(() => {
        if (!isStopping() && provider.getStatus().state !== 'failed') {
          console.error('Kera could not start cloudflared. Check the tunnel configuration.');
        }
      });
    }

    startupIssue = 'Check the MCP client stdio configuration.';
    mcp = createMcpServer(
      new KeraService(repository, config, tunnel),
      version,
      config.dataDir,
      () => {
        if (!isStopping()) signalRuntimeShutdown(stop);
      },
    );
    mcp.server.onclose = stop;
    mcp.server.onerror = () => {
      console.error('Kera received invalid MCP framing or could not send an MCP response.');
    };
    await mcp.server.connect(mcp.transport);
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
      try {
        await runtime?.close();
      } catch {
        console.error('Kera could not remove its runtime registration.');
        process.exitCode = 1;
      }
      process.off('SIGINT', stop).off('SIGTERM', stop);
      process.stdin.off('end', stop).off('close', stop).off('error', ioError);
      await drainStdout();
      process.stdout.off('error', ioError);
    }
  }
}
