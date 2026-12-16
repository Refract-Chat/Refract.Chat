import { v4 as uuidv4 } from "uuid";
import bcrypt from "bcryptjs";
import { formatGuid } from "@refract-chat/sdk";

import { INSTANCE_DOMAIN } from "./const";

/**
 * Generate a GUID for an object this instance owns
 * @param type - Object type (e.g., 'user', 'server', 'channel', 'message')
 * @returns GUID naming this instance (e.g., 'user:chat.example.com:123e4567-e89b-12d3-a456-426614174000')
 */
export function generateGuid(type: string): string {
  if (!INSTANCE_DOMAIN) throw new Error("BASE_DOMAIN must be set to a valid domain before objects can be created");
  return formatGuid(type, INSTANCE_DOMAIN, uuidv4());
}

/**
 * hash a password using bcrypt (12 salt rounds)
 * @param password - plain text password
 * @returns hashed password
 */
export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("`password` must be a non-empty string");
  }
  if (Buffer.byteLength(password, "utf8") > 72) throw new TypeError("Password must be at most 72 UTF-8 bytes");

  const SALT_ROUNDS = 12;
  return bcrypt.hash(password, SALT_ROUNDS);
}

/**
 * verify a password against its bcrypt hash
 * @param password - plain text password to verify
 * @param hash - hashed password to compare against
 * @returns true if password matches hash
 */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("`password` must be a non-empty string");
  }
  if (typeof hash !== "string" || hash.length === 0) {
    throw new TypeError("`hash` must be a non-empty string");
  }

  try {
    return await bcrypt.compare(password, hash);
  } catch (err) {
    // return false on any bcrypt/parsing error
    return false;
  }
}

/**
 * Convert a timestamp of unknown shape to epoch milliseconds.
 *
 * Sequelize hands back `Date` instances for DATE columns, and `Date` instances
 * serialise to ISO strings over JSON/socket.io. API consumers expect epoch
 * milliseconds, so every timestamp leaving the API must go through here.
 *
 * @param value - Date, ISO string or epoch milliseconds
 * @returns epoch milliseconds, or null when the value is not a usable date
 */
export function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? null : time;
  }
  if (typeof value === "string") {
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? null : time;
  }
  return null;
}
