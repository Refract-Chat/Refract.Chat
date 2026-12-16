import { BlockList, isIP } from "net";
import { IIpBan, IUserIpAddress } from "@refract-chat/sdk";
import { Op } from "sequelize";

import { ApplicationError } from "../lib/applicationError";
import { toEpochMs } from "../lib/utils";
import { normalizeIp } from "../lib/ipAddress";
import { appLogger } from "../middleware/logging";

import database from "../../models";
const { IpBan, UserIpAddress, User } = database;

// other workers pick up a change within this long; the one making it at once
const BAN_CACHE_MS = 15 * 1000;
// how often the same account and address is written back as seen
const RECORD_INTERVAL_MS = 10 * 60 * 1000;
// narrower prefixes than this would ban a large part of the internet
const MIN_PREFIX = { ipv4: 8, ipv6: 16 } as const;

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

type Family = "ipv4" | "ipv6";
export type ParsedAddress = { address: string; ip: string; prefix: number | null; family: Family };

/**
 * Parse `203.0.113.7`, `2001:db8::1` or a CIDR range such as
 * `203.0.113.0/24` into canonical form, or null when it is none of those.
 */
export function parseAddress(input: unknown): ParsedAddress | null {
  if (typeof input !== "string") return null;

  const [rawIp, rawPrefix, extra] = input.trim().split("/");
  if (extra !== undefined || !rawIp || rawIp.includes("%")) return null;

  let ip = normalizeIp(rawIp);
  const version = isIP(ip);
  if (!version) return null;

  const family: Family = version === 4 ? "ipv4" : "ipv6";
  // one spelling per IPv6 address, so a ban cannot be added twice as `::1` and `0::1`
  if (family === "ipv6") ip = new URL(`http://[${ip}]`).hostname.slice(1, -1);

  const maxPrefix = family === "ipv4" ? 32 : 128;
  if (rawPrefix === undefined) return { address: ip, ip, prefix: null, family };
  if (!/^\d{1,3}$/.test(rawPrefix)) return null;

  // A mapped IPv6 /120 is the same network as its IPv4 /24.
  const prefix = Number(rawPrefix) - (isIP(rawIp) === 6 && family === "ipv4" ? 96 : 0);
  if (prefix < 0 || prefix > maxPrefix) return null;
  if (prefix === maxPrefix) return { address: ip, ip, prefix: null, family };
  if (family === "ipv4") {
    ip = ip
      .split(".")
      .map((part, index) => maskPart(Number(part), prefix - index * 8, 8))
      .join(".");
  } else {
    const [left, right] = ip.split("::");
    const head = left ? left.split(":") : [];
    const tail = right ? right.split(":") : [];
    const parts = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
    ip = normalizeIp(
      parts.map((part, index) => maskPart(parseInt(part, 16), prefix - index * 16, 16).toString(16)).join(":"),
    );
  }
  return { address: `${ip}/${prefix}`, ip, prefix, family };
}

function maskPart(value: number, prefix: number, bits: number): number {
  const remaining = Math.max(0, bits - Math.max(0, prefix));
  return (value >>> remaining) << remaining;
}

function addToBlockList(list: BlockList, parsed: ParsedAddress) {
  if (parsed.prefix === null) list.addAddress(parsed.ip, parsed.family);
  else list.addSubnet(parsed.ip, parsed.prefix, parsed.family);
}

function blockListOf(addresses: string[]): BlockList {
  const list = new BlockList();
  for (const address of addresses) {
    const parsed = parseAddress(address);
    if (parsed) addToBlockList(list, parsed);
  }
  return list;
}

function covers(list: BlockList, ip: string | undefined): boolean {
  const parsed = parseAddress(ip);
  return !!parsed && parsed.prefix === null && list.check(parsed.ip, parsed.family);
}

let cached: { list: BlockList; loadedAt: number } | null = null;
const recentlyRecorded = new Map<string, number>();

async function toApiBans(rows: any[]): Promise<IIpBan[]> {
  const userIds = Array.from(
    new Set(rows.flatMap((row) => [row.userId, row.createdBy]).filter((id): id is number => !!id)),
  );
  const users = userIds.length
    ? await User.findAll({ where: { id: { [Op.in]: userIds } }, attributes: ["id", "username"] })
    : [];
  const usernames = new Map<number, string>(users.map((user: any) => [user.id, user.username]));

  return rows.map((row) => ({
    id: row.id,
    address: row.address,
    reason: row.reason ?? null,
    userId: row.userId ?? null,
    username: row.userId ? (usernames.get(row.userId) ?? null) : null,
    createdBy: row.createdBy,
    createdByUsername: usernames.get(row.createdBy) ?? null,
    createdAt: toEpochMs(row.createdAt) as number,
  }));
}

/**
 * Instance-wide IP bans, enforced on every API request and socket handshake.
 *
 * Bans are held in a `net.BlockList` so a range costs the same to check as a
 * single address. Each worker reloads it every few seconds, which is how a ban
 * made on one worker reaches the others.
 */
export default class IpBanService {
  static invalidate() {
    cached = null;
  }

  private static async getBlockList(): Promise<BlockList> {
    if (cached && Date.now() - cached.loadedAt < BAN_CACHE_MS) return cached.list;

    const rows = await IpBan.findAll({ attributes: ["address"] });
    cached = { list: blockListOf(rows.map((row: any) => row.address)), loadedAt: Date.now() };
    return cached.list;
  }

  static async isBanned(ip: string | undefined): Promise<boolean> {
    return covers(await this.getBlockList(), ip);
  }

  static async list(): Promise<IIpBan[]> {
    const rows = await IpBan.findAll({ order: [["createdAt", "DESC"]] });
    return toApiBans(rows);
  }

  /**
   * Ban one address or range.
   *
   * Refuses the address the admin is connected from: a ban on it would end
   * their own session with no way back in through this instance.
   */
  static async create(payload: {
    address: unknown;
    reason?: string | null;
    userId?: number | null;
    createdBy: number;
    requesterIp: string | undefined;
  }): Promise<IIpBan> {
    const parsed = parseAddress(payload.address);
    if (!parsed) {
      throw new ApplicationError(
        "invalid_parameters",
        "Enter an IPv4 or IPv6 address, or a CIDR range such as 203.0.113.0/24.",
      );
    }
    if (parsed.prefix !== null && parsed.prefix < MIN_PREFIX[parsed.family]) {
      throw new ApplicationError(
        "invalid_parameters",
        `That range is too broad. Use /${MIN_PREFIX[parsed.family]} or narrower for ${parsed.family === "ipv4" ? "IPv4" : "IPv6"}.`,
      );
    }

    const single = new BlockList();
    addToBlockList(single, parsed);
    // Behind an untrusted reverse proxy every client may appear as loopback.
    // Also reject IPv6 ranges whose network address is not itself loopback
    // but which cover ::1 (for example ::/16).
    if (LOOPBACK.check(parsed.ip, parsed.family) || single.check("::1", "ipv6")) {
      throw new ApplicationError(
        "invalid_parameters",
        "Loopback addresses belong to this server. If every user shows as one, set TRUST_PROXY for your reverse proxy.",
      );
    }

    if (covers(single, payload.requesterIp)) {
      throw new ApplicationError("invalid_parameters", "That would ban the address you are connected from.");
    }

    if (await IpBan.findOne({ where: { address: parsed.address } })) {
      throw new ApplicationError("invalid_parameters", `${parsed.address} is already banned.`);
    }

    const row = await IpBan.create({
      address: parsed.address,
      reason: payload.reason?.trim() || null,
      userId: payload.userId ?? null,
      createdBy: payload.createdBy,
    });

    this.invalidate();
    const [ban] = await toApiBans([row]);
    return ban;
  }

  /** Ban every address a user has been seen from, other than ones already covered. */
  static async banUser(payload: {
    userId: number;
    reason?: string | null;
    createdBy: number;
    requesterIp: string | undefined;
  }): Promise<{ bans: IIpBan[]; skipped: { address: string; reason: string }[] }> {
    const target = await User.findByPk(payload.userId, { attributes: ["id", "instanceRole"] });
    if (!target) throw new ApplicationError("user_not_found", "That user no longer exists.", 404);
    if (target.id === payload.createdBy)
      throw new ApplicationError("invalid_parameters", "You cannot IP ban yourself.");
    if (target.instanceRole === "ADMIN")
      throw new ApplicationError("insufficient_permissions", "Instance administrators cannot be IP banned.", 403);

    const addresses = await UserIpAddress.findAll({ where: { userId: payload.userId }, attributes: ["address"] });
    if (addresses.length === 0) {
      throw new ApplicationError(
        "invalid_parameters",
        "No addresses have been recorded for this user yet. Ban an address directly instead.",
      );
    }

    const existing = await this.getBlockList();
    const bans: IIpBan[] = [];
    const skipped: { address: string; reason: string }[] = [];

    for (const { address } of addresses) {
      if (covers(existing, address)) {
        skipped.push({ address, reason: "already banned" });
        continue;
      }
      try {
        bans.push(await this.create({ ...payload, address }));
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
        skipped.push({ address, reason: error.message });
      }
    }

    return { bans, skipped };
  }

  static async remove(banId: number): Promise<boolean> {
    const removed = await IpBan.destroy({ where: { id: banId } });
    this.invalidate();
    return removed > 0;
  }

  static async listUserAddresses(userId: number): Promise<IUserIpAddress[]> {
    const rows = await UserIpAddress.findAll({ where: { userId }, order: [["lastSeenAt", "DESC"]] });
    const list = await this.getBlockList();

    return rows.map((row: any) => ({
      address: row.address,
      firstSeenAt: toEpochMs(row.firstSeenAt) as number,
      lastSeenAt: toEpochMs(row.lastSeenAt) as number,
      banned: covers(list, row.address),
    }));
  }

  /**
   * Remember that an account connected from an address.
   *
   * Written at most every few minutes per account and address, and never
   * allowed to fail the request it came from.
   */
  static async recordUserIp(userId: number, ip: string | undefined): Promise<void> {
    const parsed = parseAddress(ip);
    if (!userId || !parsed || parsed.prefix !== null) return;

    const key = `${userId}|${parsed.address}`;
    const now = Date.now();
    if ((recentlyRecorded.get(key) ?? 0) > now - RECORD_INTERVAL_MS) return;
    if (recentlyRecorded.size > 10_000) recentlyRecorded.clear();
    recentlyRecorded.set(key, now);

    try {
      const seenAt = new Date(now);
      const [updated] = await UserIpAddress.update(
        { lastSeenAt: seenAt },
        { where: { userId, address: parsed.address } },
      );
      if (updated === 0) {
        await UserIpAddress.create({ userId, address: parsed.address, firstSeenAt: seenAt, lastSeenAt: seenAt });
      }
    } catch (error: any) {
      // a concurrent first sighting may already have created the row
      if (error?.name !== "SequelizeUniqueConstraintError") {
        recentlyRecorded.delete(key);
        appLogger.warn("could not record user address", error?.message);
      }
    }
  }

  /** forget which sightings were written, so tests see every one */
  static resetRecordThrottle() {
    recentlyRecorded.clear();
  }
}
