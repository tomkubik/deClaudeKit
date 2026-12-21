import type { HeaderMap } from '../types.js';
import { normalizeHeaders } from '../types.js';

export function ipv4ToInt(rawIp: string): number | null {
  if (!rawIp) return null;
  let ip = rawIp.trim();

  // Handle bracketed IPv6 or port suffix lightly
  if (ip.startsWith('[') && ip.includes(']')) {
    ip = ip.slice(1, ip.indexOf(']'));
  }

  // Handle IPv4-mapped IPv6 addresses like ::ffff:160.79.104.5
  const mappedMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mappedMatch) {
    ip = mappedMatch[1];
  }

  const parts = ip.split('.');
  if (parts.length !== 4) return null;

  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

export function ipInCidr(ip: string, cidr: string): boolean {
  const slashIdx = cidr.indexOf('/');
  if (slashIdx === -1) return false;

  const rangeIp = cidr.slice(0, slashIdx);
  const prefixRaw = cidr.slice(slashIdx + 1);
  if (!/^\d{1,2}$/.test(prefixRaw)) return false;

  const prefix = Number(prefixRaw);
  if (prefix < 0 || prefix > 32) return false;

  const ipInt = ipv4ToInt(ip);
  const rangeInt = ipv4ToInt(rangeIp);
  if (ipInt === null || rangeInt === null) return false;

  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (rangeInt & mask);
}

export function matchesAnyCidr(ip: string, cidrs: string[]): string | null {
  for (const cidr of cidrs) {
    if (ipInCidr(ip, cidr)) {
      return cidr;
    }
  }
  return null;
}

export function extractClientIp(
  headers?: HeaderMap,
  explicitIp?: string,
): string | undefined {
  if (explicitIp && explicitIp.trim()) {
    return explicitIp.trim();
  }
  const h = normalizeHeaders(headers);
  const cf = h['cf-connecting-ip'];
  if (cf && cf.trim()) return cf.trim();

  const xReal = h['x-real-ip'];
  if (xReal && xReal.trim()) return xReal.trim();

  const xff = h['x-forwarded-for'];
  if (xff && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return undefined;
}
