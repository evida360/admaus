import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const ROLES = ["owner", "admin", "member"];
export const ACCESS_LEVELS = ["none", "view", "chat", "edit"];

/** An error whose message is safe to show to the person who caused it. */
export class UserError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new UserError(status, message); };

export function email(value) {
  const address = typeof value === "string" ? value.trim().toLowerCase() : "";
  // printable ASCII, one @, a dot in the domain: the same addresses the MausBot server accepts in a member claim
  if (address.length > 254 || !/^[!-~]+$/.test(address) || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(address)) fail(400, "Enter a valid email address.");
  return address;
}
export function role(value) {
  if (!ROLES.includes(value)) fail(400, "Choose a valid role.");
  return value;
}

export const sha256 = (value) => createHash("sha256").update(value).digest();
export const sha256hex = (value) => createHash("sha256").update(value).digest("hex");
export const token = (bytes = 32) => randomBytes(bytes).toString("base64url");
export function sameHash(a, b) {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A fixed-window counter per key, bounded in size. */
export function rateLimiter(now = Date.now) {
  const windows = new Map();
  return function hit(key, max, ms) {
    const at = now();
    if (windows.size > 20_000) for (const [k, w] of windows) if (w.until <= at) windows.delete(k);
    let w = windows.get(key);
    if (!w || w.until <= at) { w = { count: 0, until: at + ms }; windows.set(key, w); }
    if (w.count >= max) fail(429, "Too many attempts. Try again later.");
    w.count++;
  };
}

export const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
