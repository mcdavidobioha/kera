import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { z } from 'zod';
import { dataDirSchema, DEFAULT_DATA_DIR, ensureDataDir } from './paths.js';

const decimalInteger = (schema: z.ZodNumber) =>
  z.preprocess(
    (value) => (typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value),
    schema.int(),
  );

export const redactionPolicySchema = z.enum(['redact', 'allow-unredacted-raw']).default('redact');
export type RedactionPolicy = z.output<typeof redactionPolicySchema>;
export const DASHBOARD_HOST = '127.0.0.1';
const uiPortSchema = decimalInteger(z.number().min(1).max(65_535)).default(4040);

export function loadUiPort(value?: string, env: NodeJS.ProcessEnv = process.env): number {
  const port = uiPortSchema.safeParse(value ?? env.KERA_UI_PORT);
  if (!port.success) {
    throw new Error(
      'Dashboard port (--ui-port / KERA_UI_PORT) must be an integer from 1 to 65535.',
    );
  }
  return port.data;
}

const storageSchema = z.object({
  dataDir: dataDirSchema.default(DEFAULT_DATA_DIR),
  maxStoredRequests: decimalInteger(z.number().positive()).default(1000),
  maxBodyBytes: decimalInteger(z.number().positive()).default(1_048_576),
  redactionPolicy: redactionPolicySchema,
});

const configSchema = z
  .object({
    targetUrl: z
      .string()
      .trim()
      .refine((value) => {
        try {
          parseTargetUrl(value);
          return true;
        } catch {
          return false;
        }
      }),
    listenHost: z.string().trim().refine(isListenHost).transform(unbracket).default('127.0.0.1'),
    listenPort: decimalInteger(z.number().min(1).max(65_535)).default(4000),
    logLevel: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
    tunnel: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .default(false),
  })
  .extend(storageSchema.shape)
  .strict();

type LoadedConfig = z.output<typeof configSchema>;
export type KeraConfig = Omit<LoadedConfig, 'redactionPolicy' | 'tunnel'> & {
  redactionPolicy?: RedactionPolicy;
  tunnel?: boolean;
};

export function parseTargetUrl(value: string): URL {
  if (/^https?:\/\/[^/\\]/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.hostname && url.port !== '0' && !url.username && !url.password) return url;
    } catch {
      // Report invalid URLs without including their contents.
    }
  }
  throw new Error('Set targetUrl (KERA_TARGET_URL) to an HTTP or HTTPS URL without credentials.');
}

const overridesSchema = z.record(z.string(), z.unknown());

function storageEnvironment(env: NodeJS.ProcessEnv) {
  return {
    dataDir: env.KERA_DATA_DIR,
    maxStoredRequests: env.KERA_MAX_STORED_REQUESTS,
    maxBodyBytes: env.KERA_MAX_BODY_BYTES,
    redactionPolicy: env.KERA_REDACTION_POLICY,
  };
}

export function loadStorageConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = storageSchema.safeParse(storageEnvironment(env));
  if (!parsed.success)
    throw new Error(
      'Check Kera data directory, retention, body limit (KERA_MAX_BODY_BYTES), and redaction settings.',
    );
  return { ...parsed.data, dataDir: ensureDataDir(parsed.data.dataDir) };
}

export async function loadConfig(
  overrides: unknown = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<LoadedConfig> {
  const explicit = overridesSchema.safeParse(overrides);
  if (!explicit.success) throw new Error('Kera startup options must be an object.');

  const envOptions = {
    ...storageEnvironment(env),
    targetUrl: env.KERA_TARGET_URL,
    listenHost: env.KERA_LISTEN_HOST,
    listenPort: env.KERA_LISTEN_PORT,
    logLevel: env.KERA_LOG_LEVEL,
    tunnel: env.KERA_TUNNEL,
  };
  const definedOverrides = Object.entries(explicit.data).filter(([, value]) => value !== undefined);
  const parsed = configSchema.safeParse({ ...envOptions, ...Object.fromEntries(definedOverrides) });
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map((issue) => issue.path[0] ?? 'startup options'));
    throw new Error(
      `Invalid Kera configuration: ${[...fields].join(', ')}. See docs/CONFIGURATION.md.`,
    );
  }

  if (parsed.data.tunnel && parsed.data.listenHost !== '127.0.0.1') {
    throw new Error('Tunneling requires listenHost (KERA_LISTEN_HOST) to be 127.0.0.1.');
  }
  await rejectSelfTarget(parsed.data, parseTargetUrl(parsed.data.targetUrl));
  return { ...parsed.data, dataDir: ensureDataDir(parsed.data.dataDir) };
}

function unbracket(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

export function isListenHost(host: unknown): host is string {
  if (typeof host !== 'string') return false;
  if (host.includes('%')) return false;
  const unbracketed = unbracket(host);
  if (unbracketed !== host) return isIP(unbracketed) === 6;
  const hostnamePattern =
    /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.?$/i;
  return isIP(host) !== 0 || (host.length <= 254 && hostnamePattern.test(host));
}

export function canonicalHost(host: string): string {
  const name = unbracket(host).toLowerCase();
  if (name === 'localhost.') return 'localhost';
  if (isIP(name) !== 6) return name;

  const ipv6 = unbracket(new URL(`http://[${name}]`).hostname);
  if (!ipv6.startsWith('::ffff:')) return ipv6;

  const [high = '0', low = '0'] = ipv6.slice('::ffff:'.length).split(':');
  const upper = Number.parseInt(high, 16);
  const lower = Number.parseInt(low, 16);
  return [upper >>> 8, upper & 255, lower >>> 8, lower & 255].join('.');
}

function addressKey(host: string): string {
  const address = canonicalHost(host);
  if (
    address === 'localhost' ||
    address === '::1' ||
    address === '::' ||
    address === '0.0.0.0' ||
    (isIP(address) === 4 && address.startsWith('127.'))
  )
    return '127.0.0.1';
  return address;
}

async function resolveHost(host: string): Promise<string[]> {
  const address = canonicalHost(host);
  if (isIP(address) !== 0) return [address];
  const resolved = (await lookup(host, { all: true })).map(({ address }) => address);
  return address === 'localhost' ? [address, ...resolved] : resolved;
}

export async function rejectSelfTarget(
  config: Pick<KeraConfig, 'listenHost' | 'listenPort'>,
  target: URL,
  resolvedTarget?: readonly string[],
): Promise<void> {
  const targetPort = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;
  if (targetPort !== config.listenPort) return;

  const targetHost = canonicalHost(target.hostname);
  const listenHost = canonicalHost(config.listenHost);
  const wildcard = listenHost === '0.0.0.0' || listenHost === '::';
  const selfTarget = new Error(
    `Kera's target points to its own listener on port ${String(config.listenPort)}. Change targetUrl (KERA_TARGET_URL) or listenPort (KERA_LISTEN_PORT).`,
  );
  if (addressKey(targetHost) === addressKey(listenHost)) throw selfTarget;

  let targetAddresses: readonly string[];
  let listenerAddresses: string[];
  try {
    targetAddresses = resolvedTarget ?? (await resolveHost(target.hostname));
    if (wildcard) {
      const interfaces = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []);
      listenerAddresses = [
        listenHost,
        ...interfaces
          .filter(({ family }) => listenHost === '::' || family === 'IPv4')
          .map(({ address }) => address),
      ];
    } else {
      listenerAddresses = await resolveHost(config.listenHost);
    }
  } catch {
    throw new Error(
      'Could not resolve targetUrl or listenHost to check for a forwarding loop. Use a resolvable hostname or IP address.',
    );
  }

  const listenerKeys = new Set(listenerAddresses.map(addressKey));
  if (targetAddresses.some((address) => listenerKeys.has(addressKey(address)))) throw selfTarget;
}
