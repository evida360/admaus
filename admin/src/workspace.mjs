// Who may do what to whom. Every action re-reads the actor's role from the store, so a role change or removal takes
// effect on the very next request. See docs/roles.md for the same table in prose.
import { randomBytes } from "node:crypto";
import { ownersAfter } from "./store.mjs";
import { email as emailOf, fail, role as roleOf, sha256hex, token } from "./util.mjs";

export const TICKET_TTL_MS = 7 * 24 * 60 * 60_000;
export const SERVER_CODE_TTL_MS = 10 * 60_000;
/** The built-in server administrator: always an owner, has no email, signs in only with a code from the server. */
export const isServerAdmin = (address) => /^server-admin-[0-9a-f]{16}@admaus\.invalid$/.test(address ?? "");
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
/** "ABCD-EFGH-JKLM": 60 bits, easy to read from a terminal and type. */
function serverCode() {
  const bytes = randomBytes(12);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % 32]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}
const normalizeCode = (raw) => (typeof raw === "string" ? raw.toUpperCase().replace(/[^A-Z0-9]/g, "") : "");

/** Throws unless `actor` may give `address` the role `next` (null: remove), given their current role `current`. */
export function authorize(actor, address, current, next) {
  if (isServerAdmin(address)) fail(409, "The server administrator is managed on the server, not here.");
  if (actor.email === address) fail(409, "You cannot change your own role or remove yourself. Ask another owner.");
  if (actor.role === "owner") return;
  if (actor.role === "admin") {
    if (current && current !== "member") fail(403, "Only owners can change or remove owners and admins.");
    if (next && next !== "member") fail(403, "Only owners can invite or promote owners and admins.");
    return;
  }
  fail(403, "Only owners and admins can manage the workspace.");
}

export function createWorkspace({ config, store, protocol, mailer, now = Date.now }) {
  const actorRole = (actor) => {
    const current = store.roleOf(actor.email);
    if (current !== "owner" && current !== "admin") fail(403, "Your administrator access has ended.");
    return { ...actor, role: current };
  };

  async function newTicket(address, audience, by) {
    const raw = token();
    await store.update((data) => {
      for (const [hash, t] of Object.entries(data.tickets)) if (t.until <= now() || (t.email === address && t.audience === audience)) delete data.tickets[hash];
      data.tickets[sha256hex(raw)] = { email: address, audience, by, until: now() + TICKET_TTL_MS };
    });
    return `${config.publicUrl}/${audience}/#ticket=${raw}`;
  }

  async function sendInvite(address, memberRole, by) {
    const link = await newTicket(address, "team", by);
    if (!mailer) return { link, delivery: { status: "not_sent", reason: "Email is not configured; share the link yourself." } };
    const lines = [
      `${by} invited you to ${config.teamName} on MausBot as ${memberRole}.`, "",
      "Open this link to sign in (it works once, for 7 days):", link, "",
      `Later, sign in at ${config.publicUrl}/team with this email address; we will email you a one-time code.`,
      ...(memberRole !== "member" ? ["", `As ${memberRole}, you manage the workspace at ${config.publicUrl}/admin`] : []),
      "", "If you did not expect this, ignore this email.",
    ];
    try {
      const sent = await mailer.send({ to: address, subject: `You're invited to ${config.teamName}`, text: lines.join("\n") });
      return { link, delivery: { status: "sent", ...sent } };
    } catch (error) {
      return { link, delivery: { status: "failed", reason: String(error.message).slice(0, 200) } };
    }
  }

  return {
    actorRole,
    /** Creates the built-in server administrator once; returns its address. */
    async ensureServerAdmin() {
      return store.update((data) => {
        const existing = Object.keys(data.members).find(isServerAdmin);
        if (existing) { data.members[existing].role = "owner"; return existing; }
        const address = `server-admin-${randomBytes(8).toString("hex")}@admaus.invalid`;
        data.members[address] = { role: "owner", addedAt: new Date(now()).toISOString(), addedBy: "server" };
        return address;
      });
    },
    /** A one-use sign-in code for /admin, shown on the server (log or CLI). Default: the server administrator. */
    async newServerCode(address) {
      const code = serverCode();
      await store.update((data) => {
        address ??= Object.keys(data.members).find(isServerAdmin);
        const current = data.members[address]?.role;
        if (current !== "owner" && current !== "admin") fail(400, `${address ?? "that address"} is not an owner or admin.`);
        for (const [hash, t] of Object.entries(data.tickets)) if (t.until <= now() || (t.email === address && t.audience === "server-code")) delete data.tickets[hash];
        data.tickets[sha256hex(normalizeCode(code))] = { email: address, audience: "server-code", by: "server", until: now() + SERVER_CODE_TTL_MS };
      });
      return { code, email: address, expiresInMinutes: SERVER_CODE_TTL_MS / 60_000 };
    },
    async redeemServerCode(raw) {
      const code = normalizeCode(raw);
      if (!/^[A-Z2-9]{12}$/.test(code)) fail(400, "Enter the 12-character code from the server, like ABCD-EFGH-JKLM.");
      return store.update((data) => {
        const hash = sha256hex(code), ticket = data.tickets[hash];
        if (!ticket || ticket.audience !== "server-code" || ticket.until <= now()) fail(401, "That code is not valid or has expired. Get a new one on the server.");
        delete data.tickets[hash];
        const current = data.members[ticket.email]?.role;
        if (current !== "owner" && current !== "admin") fail(403, "This account no longer manages the workspace.");
        return { email: ticket.email, role: current };
      });
    },
    async invite(actor, rawEmail, rawRole, { send = true } = {}) {
      actor = actorRole(actor);
      const address = emailOf(rawEmail), next = roleOf(rawRole);
      await store.update((data) => {
        const current = data.members[address]?.role ?? null;
        if (current) fail(409, "This person is already in the workspace. Change their role from their row.");
        authorize(actor, address, null, next);
        data.members[address] = { role: next, addedAt: new Date(now()).toISOString(), addedBy: actor.email };
      });
      const result = send ? await sendInvite(address, next, actor.email) : { link: await newTicket(address, "team", actor.email), delivery: { status: "not_sent" } };
      await store.update((data) => { if (data.members[address]) data.invitations[address] = { ...result.delivery, by: actor.email, at: new Date(now()).toISOString() }; });
      return { email: address, role: next, ...result };
    },
    async resend(actor, rawEmail) {
      actor = actorRole(actor);
      const address = emailOf(rawEmail);
      const current = store.roleOf(address);
      if (!current) fail(404, "This person is not in the workspace.");
      authorize(actor, address, current, current);
      const result = await sendInvite(address, current, actor.email);
      await store.update((data) => { if (data.members[address]) data.invitations[address] = { ...result.delivery, by: actor.email, at: new Date(now()).toISOString() }; });
      return result;
    },
    async signInLink(actor, rawEmail) {
      actor = actorRole(actor);
      const address = emailOf(rawEmail);
      const current = store.roleOf(address);
      if (!current) fail(404, "This person is not in the workspace.");
      authorize(actor, address, current, current);
      return { link: await newTicket(address, "team", actor.email) };
    },
    async changeRole(actor, rawEmail, rawRole) {
      actor = actorRole(actor);
      const address = emailOf(rawEmail), next = roleOf(rawRole);
      const before = await store.update((data) => {
        const current = data.members[address]?.role ?? null;
        if (!current) fail(404, "This person is not in the workspace.");
        authorize(actor, address, current, next);
        if (ownersAfter(data, address, next) < 1) fail(409, "The workspace needs at least one owner.");
        data.members[address].role = next;
        return current;
      });
      // A pairing at the new role ends the person's sessions at the old one at once (server/cloud-home.ts).
      if (before !== next) {
        try { await protocol.pairing(address, next); }
        catch (error) { await store.update((data) => { if (data.members[address]) data.members[address].role = before; }); throw error; }
      }
      return { email: address, role: next };
    },
    async remove(actor, rawEmail) {
      actor = actorRole(actor);
      const address = emailOf(rawEmail);
      const before = await store.update((data) => {
        const current = data.members[address] ?? null;
        if (!current) fail(404, "This person is not in the workspace.");
        authorize(actor, address, current.role, null);
        if (ownersAfter(data, address, null) < 1) fail(409, "The workspace needs at least one owner.");
        delete data.members[address];
        delete data.invitations[address];
        for (const [hash, t] of Object.entries(data.tickets)) if (t.email === address) delete data.tickets[hash];
        return current;
      });
      try { return { email: address, ...(await protocol.memberLeft(address)) }; }
      catch (error) { await store.update((data) => { data.members[address] ??= before; }); throw error; }
    },
    async setPolicy(actor, document) {
      actor = actorRole(actor);
      if (actor.role !== "owner") fail(403, "Only owners can change the workspace rules.");
      const { validatePolicy, policyFingerprint } = await import("./protocol.mjs");
      validatePolicy(document);
      const before = await store.update((data) => {
        const previous = { policy: data.policy, policyVersion: data.policyVersion };
        data.policyVersion = (data.policyVersion ?? 0) + 1;
        data.policy = document === null ? null : { version: data.policyVersion, fingerprint: policyFingerprint(document), document };
        return previous;
      });
      try { await protocol.policyChanged(); }
      catch (error) { await store.update((data) => Object.assign(data, before)); throw error; }
      return { policy: store.read().policy };
    },
    /** One-use link redemption: who it signs in, or an error. Admin links require a current owner or admin. */
    async redeemTicket(raw, audience) {
      if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(raw)) fail(401, "This sign-in link is not valid.");
      return store.update((data) => {
        const hash = sha256hex(raw), ticket = data.tickets[hash];
        if (!ticket || ticket.until <= now() || ticket.audience !== audience) fail(401, "This sign-in link is not valid or has expired. Ask an admin for a new one.");
        delete data.tickets[hash];
        const current = data.members[ticket.email]?.role;
        if (!current) fail(401, "This person is no longer in the workspace.");
        if (audience === "admin" && current === "member") fail(403, "This link is for administrators only.");
        if (data.invitations[ticket.email]) data.invitations[ticket.email].acceptedAt = new Date(now()).toISOString();
        return { email: ticket.email, role: current };
      });
    },
    newTicket,
  };
}
