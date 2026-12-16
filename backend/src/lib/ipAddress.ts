import { BlockList, isIP } from "node:net";

/**
 * normalize IP address - handle IPv6-mapped IPv4 addresses
 */
export function normalizeIp(ip: string): string {
  const value = ip.trim().toLowerCase();
  if (isIP(value) !== 6 || value.includes("%")) return value;
  const canonical = new URL(`http://[${value}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (!mapped) return canonical;
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
}

// addresses that aren't on the public internet: this host, its networks, and ones never routed
const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv6");
}

/** Whether an address is on a private, loopback, link-local or otherwise unrouted network. Not an address: true. */
export function isPrivateAddress(address: string): boolean {
  const value = normalizeIp(address);
  const family = isIP(value);
  // a zone (fe80::1%eth0) only ever names a link-local address
  if (!family || value.includes("%")) return true;
  return PRIVATE.check(value, family === 6 ? "ipv6" : "ipv4");
}
