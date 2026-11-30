import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isCloudEdition } from '@teros/shared';
import { HandlerError } from '../ws-framework/WsRouter';

export type HostResolver = (host: string) => Promise<string[]>;

const defaultResolver: HostResolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

function v4Octets(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map(Number);
  return octets.every((o) => Number.isInteger(o) && o >= 0 && o <= 255) ? octets : null;
}

function unmapV6(address: string): string {
  const lower = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return mapped[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (!hex) return lower;
  const [hi, lo] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

export function isLinkLocalAddress(raw: string): boolean {
  const address = unmapV6(raw);
  const v4 = v4Octets(address);
  if (v4) return v4[0] === 169 && v4[1] === 254;
  return /^fe[89ab][0-9a-f]:/.test(address) || address.startsWith('fd00:ec2::');
}

export function isNonPublicAddress(raw: string): boolean {
  const address = unmapV6(raw);
  const v4 = v4Octets(address);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  return (
    address === '::' ||
    address === '::1' ||
    /^f[cd][0-9a-f]{2}:/.test(address) ||
    /^fe[89ab][0-9a-f]:/.test(address) ||
    address.startsWith('ff') ||
    address.startsWith('64:ff9b:')
  );
}

export async function providerUrlProblem(
  rawUrl: string,
  cloud: boolean = isCloudEdition(),
  resolve: HostResolver = defaultResolver,
): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'The address is not a valid URL (example: http://localhost:11434).';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'The address must start with http:// or https://.';
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await resolve(host);
    } catch {
      return null;
    }
  }
  const blocked = cloud ? isNonPublicAddress : isLinkLocalAddress;
  if (addresses.some(blocked)) {
    return cloud
      ? `${url.hostname} is a private or internal address; Teros cloud only connects to public provider addresses.`
      : `${url.hostname} is a link-local address (such as a cloud metadata service), not a model provider.`;
  }
  return null;
}

export async function assertProviderUrlAllowed(
  rawUrl: string,
  cloud: boolean = isCloudEdition(),
  resolve: HostResolver = defaultResolver,
): Promise<void> {
  const problem = await providerUrlProblem(rawUrl, cloud, resolve);
  if (problem) throw new HandlerError('PROVIDER_URL_NOT_ALLOWED', problem);
}
