import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { redactDiagnostic } from '../redaction/redact.js';
import {
  cloudflaredEnvironment,
  resolveCloudflared,
  unavailableMessage,
} from './cloudflared-binary.js';
import type { TunnelProvider, TunnelStatus } from './tunnel-provider.js';

const startupTimeoutMs = 30_000;
const shutdownTimeoutMs = 2000;
// Match the hostname in cloudflared's announcement table, including its JSON log format.
const quickTunnelUrl =
  /(?:^|[\s|"])(https:\/\/[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.trycloudflare\.com)(?=$|[\s|"])/i;
const offlineMessage =
  'Cloudflare Quick Tunnel could not connect. Check internet access and Cloudflare Tunnel connectivity, then restart Kera.';
const launchMessage =
  'Kera could not launch cloudflared. Check executable permissions or set KERA_CLOUDFLARED_PATH to a working binary, then restart Kera.';
const closedMessage = 'Cloudflare Quick Tunnel was closed.';

function launchCloudflared(executable: string, localPort: number) {
  // Ignore named-tunnel config and environment so the origin is always Kera's loopback listener.
  return spawn(
    executable,
    [
      'tunnel',
      '--config',
      '',
      '--no-autoupdate',
      '--metrics',
      '127.0.0.1:0',
      '--loglevel',
      'info',
      '--url',
      `http://127.0.0.1:${String(localPort)}`,
    ],
    { env: cloudflaredEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
}

export class CloudflaredTunnel implements TunnelProvider {
  #status: TunnelStatus = { state: 'idle' };
  #close: (() => Promise<void>) | undefined;
  #closing: Promise<void> | undefined;

  constructor(
    private readonly dataDir: string,
    private readonly onUrlChange?: (url: string | null) => void,
  ) {}

  getStatus(): TunnelStatus {
    return { ...this.#status };
  }

  getUrl(): string | null {
    return this.#status.state === 'active' ? this.#status.url : null;
  }

  #setStatus(status: TunnelStatus) {
    const previous = this.getUrl();
    this.#status = status;
    const current = this.getUrl();
    if (current !== previous) this.onUrlChange?.(current);
  }

  #fail(message: string): Error {
    this.#setStatus({ state: 'failed', message });
    console.error(`Kera tunnel: ${message} Local capture remains available.`);
    return new Error(message);
  }

  async close(): Promise<void> {
    const closing = this.#close?.();
    if (!closing) return;
    this.#closing = closing;
    try {
      await closing;
    } finally {
      if (this.#closing === closing) this.#closing = undefined;
    }
  }

  async start(localPort: number): Promise<{ url: string; close(): Promise<void> }> {
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65_535) {
      throw new Error('Set the local tunnel port to an integer from 1 to 65535.');
    }
    // A stopped tunnel is idle at once, but its cloudflared child may still be exiting.
    if (this.#closing) {
      this.#setStatus({ state: 'starting' });
      await this.#closing;
    }
    if (this.#close) throw new Error('A Cloudflare Quick Tunnel is already running or starting.');

    const controller = new AbortController();
    const resolution = resolveCloudflared(this.dataDir, controller.signal);
    this.#setStatus({ state: 'starting' });
    this.#close = async () => {
      controller.abort();
      this.#setStatus({ state: 'idle' });
      await resolution.catch(() => {});
    };

    let executable: string;
    try {
      executable = await resolution;
      controller.signal.throwIfAborted();
    } catch (error) {
      if (controller.signal.aborted) throw new Error(closedMessage);
      throw this.#fail(error instanceof Error ? error.message : unavailableMessage);
    } finally {
      this.#close = undefined;
    }
    return await this.#startChild(executable, localPort);
  }

  #startChild(
    executable: string,
    localPort: number,
  ): Promise<{ url: string; close(): Promise<void> }> {
    let child: ReturnType<typeof launchCloudflared>;
    try {
      child = launchCloudflared(executable, localPort);
    } catch {
      throw this.#fail(launchMessage);
    }

    let stopping = false;
    let failure: string | undefined;
    let startupTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const closed = new Promise<void>((resolve) => {
      child.once('close', () => {
        clearTimeout(killTimer);
        this.#close = undefined;
        resolve();
      });
    });
    const close = () => {
      if (!stopping) {
        stopping = true;
        clearTimeout(startupTimer);
        this.#setStatus({ state: 'idle' });
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          killTimer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }, shutdownTimeoutMs);
        }
      }
      return closed;
    };
    this.#close = close;
    this.#setStatus({ state: 'starting' });

    return new Promise((resolve, reject) => {
      let url: string | undefined;
      let registered = false;
      startupTimer = setTimeout(() => {
        failure = offlineMessage;
        void close();
      }, startupTimeoutMs);

      child.on('error', (error: NodeJS.ErrnoException) => {
        if (stopping) {
          console.error('Kera could not signal cloudflared during tunnel shutdown.');
          return;
        }
        failure = error.code === 'ENOENT' ? unavailableMessage : launchMessage;
        void close();
      });
      child.once('close', () => {
        clearTimeout(startupTimer);
        if (!failure && !stopping) {
          failure =
            this.#status.state === 'active'
              ? 'Cloudflare Quick Tunnel exited. Check the cloudflared diagnostics and restart Kera.'
              : offlineMessage;
        }
        reject(failure ? this.#fail(failure) : new Error(closedMessage));
      });

      const onLine = (line: string) => {
        line = stripVTControlCharacters(line);
        console.error(`cloudflared: ${redactDiagnostic(line)}`);
        if (this.#status.state !== 'starting') return;
        url ??= quickTunnelUrl.exec(line)?.[1];
        registered ||= line.includes('Registered tunnel connection');
        // A URL is assigned before the first edge connection is established.
        if (url && registered && child.exitCode === null && child.signalCode === null) {
          clearTimeout(startupTimer);
          this.#setStatus({ state: 'active', url });
          resolve({
            url,
            // A handle from a prior run cannot close a newly started tunnel.
            close: () => (this.#close === close ? close() : closed),
          });
        }
      };
      for (const input of [child.stdout, child.stderr]) {
        createInterface({ input, crlfDelay: Infinity }).on('line', onLine);
      }
    });
  }
}
