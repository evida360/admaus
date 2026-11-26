// The Admin side of the OpenMausBot "Team Cloud" contract, as the open-source server (Apache-2.0) defines it in
// server/cloud-home.ts, server/cloud-team-roster.ts and server/cloud-team-policy.ts. Every request in either direction
// is HMAC-SHA256 signed with the shared secret (OMB_CLOUD_BOOTSTRAP_SECRET) and carries a timestamp and a nonce.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { fail } from "./util.mjs";

const SKEW_S = 300;
const b64hash = (body) => createHash("sha256").update(body).digest("base64url");

export function createProtocol(config, { fetchImpl = fetch, now = Date.now } = {}) {
  const hmac = (text) => createHmac("sha256", config.secret).update(text).digest("base64url");
  /** Admin -> server (server/cloud-home.ts cloudRequestSignature). */
  const requestSignature = (ts, nonce, method, target, body) => hmac(`v1\n${ts}\n${nonce}\n${method}\n${target}\n${b64hash(body)}`);
  /** Server -> Admin (teamRosterSignature, teamPolicySignature): a context string of their own per route. */
  const machineSignature = (context, ts, nonce, body) => hmac(`${context}\n${config.machineId}\n${ts}\n${nonce}\n${b64hash(body)}`);

  const seen = new Map();
  /** Null when the server's signed request is genuine and fresh; otherwise the refusal code. */
  function verifyMachine(context, headers, body) {
    const ts = String(headers["x-omb-cloud-timestamp"] ?? ""), nonce = String(headers["x-omb-cloud-nonce"] ?? "");
    if (headers["x-omb-cloud-machine"] !== config.machineId) return "unknown_machine";
    const given = /^v1=([A-Za-z0-9_-]{43})$/.exec(String(headers["x-omb-cloud-signature"] ?? ""))?.[1];
    if (!given) return "invalid_signature";
    const a = Buffer.from(given, "base64url"), b = Buffer.from(machineSignature(context, ts, nonce, body), "base64url");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return "invalid_signature";
    if (!/^\d{1,12}$/.test(ts) || Math.abs(now() / 1000 - Number(ts)) > SKEW_S) return "stale_request";
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) return "invalid_signature";
    const at = now();
    for (const [n, until] of seen) if (until <= at) seen.delete(n);
    if (seen.has(nonce)) return "replayed_request";
    if (seen.size > 50_000) return "busy";
    seen.set(nonce, at + 2 * SKEW_S * 1000);
    return null;
  }

  async function signed(path, payload) {
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(now() / 1000)), nonce = randomBytes(18).toString("base64url");
    const response = await fetchImpl(`${config.coreUrl}${path}`, {
      method: "POST", redirect: "error", body, signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json", "x-omb-cloud-timestamp": ts, "x-omb-cloud-nonce": nonce,
        "x-omb-cloud-signature": `v1=${requestSignature(ts, nonce, "POST", path, body)}` },
    });
    const text = await response.text();
    let json; try { json = JSON.parse(text); } catch { json = {}; }
    return { status: response.status, body: json };
  }

  return {
    verifyMachine,
    /** A one-time pairing code for one member at one role. Pairing someone at a new role ends their sessions at the old role. */
    async pairing(address, memberRole, invitedBy) {
      const member = { email: address, role: memberRole, ...(invitedBy && invitedBy !== address ? { invitedBy } : {}) };
      const answer = await signed("/api/cloud/pairing", { label: `${config.teamName} (admaus)`, ttlSeconds: 120, team: { id: config.teamId, name: config.teamName }, member });
      if (answer.status !== 200 || typeof answer.body.code !== "string") fail(502, `The MausBot server refused the sign-in (HTTP ${answer.status}${answer.body.error ? `: ${answer.body.error}` : ""}).`);
      return answer.body.code;
    },
    /** Ends a removed member's sessions; their private chats and own bots are handled by the server (docs/roles.md). */
    async memberLeft(address) {
      const answer = await signed("/api/cloud/team/member-left", { email: address });
      if (answer.status !== 200) fail(502, `The MausBot server did not confirm the removal (HTTP ${answer.status}).`);
      return answer.body;
    },
    async policyChanged() {
      const answer = await signed("/api/cloud/team/policy-changed", {});
      if (answer.status !== 200) fail(502, `The MausBot server was not told about the new rules (HTTP ${answer.status}).`);
    },
  };
}

// ---- team rules (server/cloud-team-policy.ts) ----
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
export const policyFingerprint = (document) => createHash("sha256").update(canonical(document)).digest("hex").slice(0, 16);

/** The same checks the server makes, so a rule it would refuse is refused here with a readable reason. */
export function validatePolicy(document) {
  if (document === null) return null;
  const object = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (!object(document) || document.schema !== 1 || !object(document.limits) || Object.keys(document).some((k) => k !== "schema" && k !== "limits")) {
    fail(400, 'Rules must look like {"schema": 1, "limits": { ... }}.');
  }
  const lists = {
    allowedEngines: [64, (s) => /^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(s)],
    allowedApps: [200, (s) => /^(?!__proto__$)[a-z0-9_][a-z0-9_-]{0,63}$/.test(s)],
    allowedMcpServers: [100, (s) => s.trim().length > 0 && s.trim().length <= 200],
    allowedComputers: [3, (s) => ["cloudDesktop", "vps", "memberComputer"].includes(s)],
  };
  for (const [key, value] of Object.entries(document.limits)) {
    if (key === "remoteAccess" && (value === "allowed" || value === "off")) continue;
    if (key === "requireFreshPolicy" && typeof value === "boolean") continue;
    if (lists[key]) {
      if (value === "all" || (key === "allowedMcpServers" && value === "team")) continue;
      const [max, valid] = lists[key];
      if (Array.isArray(value) && value.length <= max && value.every((s) => typeof s === "string" && valid(s))) continue;
    }
    fail(400, `The rule "${key}" is not valid.`);
  }
  return document;
}
