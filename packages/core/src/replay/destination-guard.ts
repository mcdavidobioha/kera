import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction, type Socket } from 'node:net';
import {
  canonicalHost,
  parseTargetUrl,
  rejectSelfTarget,
  type KeraConfig,
} from '../config/config.js';

export type ReplayTargetConfig = Pick<KeraConfig, 'targetUrl' | 'listenHost' | 'listenPort'>;

const localIPv4 = subnetList('ipv4', [
  ['10.0.0.0', 8],
  ['127.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
]);
const localIPv6 = subnetList('ipv6', [
  ['::1', 128],
  ['fc00::', 7],
]);
const blockedIPv4 = subnetList('ipv4', [
  ['0.0.0.0', 8],
  ['100.64.0.0', 10],
  ['169.254.0.0', 16],
  ['168.63.129.16', 32],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]);
const publicIPv6 = subnetList('ipv6', [['2000::', 3]]);
const blockedIPv6 = subnetList('ipv6', [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['fd00:ec2::254', 128],
  ['fd20:ce::254', 128],
]);

function subnetList(family: 'ipv4' | 'ipv6', ranges: [string, number][]): BlockList {
  const list = new BlockList();
  for (const [address, prefix] of ranges) list.addSubnet(address, prefix, family);
  return list;
}

function isAllowedAddress(host: string, address: string, family: 4 | 6): boolean {
  const localhost = host === 'localhost';
  if (family === 4) {
    if (blockedIPv4.check(address, 'ipv4')) return false;
    if (localhost) return address.startsWith('127.');
    return !localIPv4.check(address, 'ipv4') || host === address;
  }

  if (blockedIPv6.check(address, 'ipv6')) return false;
  if (localhost) return address === '::1';
  if (localIPv6.check(address, 'ipv6')) return host === address;
  return publicIPv6.check(address, 'ipv6');
}

export interface ReplayDestination {
  target: URL;
  family: 4 | 6;
  lookup: LookupFunction;
  matches(socket: Pick<Socket, 'remoteAddress' | 'remotePort'>): boolean;
}

export async function resolveReplayDestination(
  config: ReplayTargetConfig,
  additionalListener?: Pick<KeraConfig, 'listenHost' | 'listenPort'>,
): Promise<ReplayDestination> {
  const target = parseTargetUrl(config.targetUrl);
  const host = canonicalHost(target.hostname);
  let addresses: string[];
  try {
    addresses = isIP(host)
      ? [host]
      : (await lookup(target.hostname, { all: true })).map(({ address }) => canonicalHost(address));
  } catch {
    throw new Error('Could not resolve the configured replay target.');
  }
  // Reject mixed DNS results rather than selecting a public address from a suspicious set.
  for (const address of addresses) {
    const family = isIP(address);
    if ((family !== 4 && family !== 6) || !isAllowedAddress(host, address, family)) {
      throw new Error('The configured replay target resolves to a blocked address.');
    }
  }
  const address =
    (host === 'localhost' ? addresses.find((ip) => isIP(ip) === 4) : undefined) ?? addresses[0];
  if (address === undefined) throw new Error('The configured replay target has no addresses.');
  await rejectSelfTarget(config, target, addresses);
  if (additionalListener) await rejectSelfTarget(additionalListener, target, addresses);

  const family = isIP(address) === 4 ? 4 : 6;
  const port = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;
  return {
    target,
    family,
    lookup: (_hostname, options, callback) => {
      if (options.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    },
    matches: ({ remoteAddress, remotePort }) =>
      remoteAddress !== undefined &&
      remotePort === port &&
      isIP(remoteAddress) !== 0 &&
      !remoteAddress.includes('%') &&
      canonicalHost(remoteAddress) === address,
  };
}

export function isSafeReplayRedirect(target: URL, location: string): boolean {
  if (!location || /[^\x21-\x7e]/.test(location) || location.includes('\\')) return false;
  try {
    const redirect = new URL(location, target);
    return (
      redirect.protocol === target.protocol &&
      redirect.origin === target.origin &&
      redirect.username === '' &&
      redirect.password === ''
    );
  } catch {
    return false;
  }
}
