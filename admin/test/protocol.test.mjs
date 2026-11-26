import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { createProtocol, policyFingerprint } from "../src/protocol.mjs";
import { config, SECRET } from "./helpers.mjs";

// The server's own formulas, copied from OpenMausBot server/cloud-team-roster.ts and server/cloud-home.ts.
const bodyHash = (body) => createHash("sha256").update(body).digest("base64url");
const teamRosterSignature = (secret, machineId, ts, nonce, body) =>
  createHmac("sha256", secret).update(`omb-team-roster-v1\n${machineId}\n${ts}\n${nonce}\n${bodyHash(body)}`).digest("base64url");
const cloudRequestSignature = (secret, ts, nonce, method, target, body) =>
  createHmac("sha256", secret).update(`v1\n${ts}\n${nonce}\n${method}\n${target}\n${bodyHash(body)}`).digest("base64url");

test("verifies the server's roster signature and refuses replays, staleness and other machines", () => {
  const p = createProtocol(config());
  const body = JSON.stringify({ v: 1, emails: ["a@b.io"] }), ts = String(Math.floor(Date.now() / 1000)), nonce = "n".repeat(24);
  const headers = { "x-omb-cloud-machine": "acme-1", "x-omb-cloud-timestamp": ts, "x-omb-cloud-nonce": nonce, "x-omb-cloud-signature": `v1=${teamRosterSignature(SECRET, "acme-1", ts, nonce, body)}` };
  assert.equal(p.verifyMachine("omb-team-roster-v1", headers, body), null);
  assert.equal(p.verifyMachine("omb-team-roster-v1", headers, body), "replayed_request");
  assert.equal(p.verifyMachine("omb-team-policy-v1", { ...headers, "x-omb-cloud-nonce": "m".repeat(24) }, body), "invalid_signature", "a roster signature is not a policy signature");
  assert.equal(p.verifyMachine("omb-team-roster-v1", { ...headers, "x-omb-cloud-machine": "other" }, body), "unknown_machine");
  const old = String(Math.floor(Date.now() / 1000) - 3600);
  assert.equal(p.verifyMachine("omb-team-roster-v1", { ...headers, "x-omb-cloud-timestamp": old, "x-omb-cloud-nonce": "o".repeat(24), "x-omb-cloud-signature": `v1=${teamRosterSignature(SECRET, "acme-1", old, "o".repeat(24), body)}` }, body), "stale_request");
});

test("signs pairing requests exactly as the server verifies them", async () => {
  let seen;
  const p = createProtocol(config(), { fetchImpl: async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ code: "ABCD-EFGH-JKLM" }), { status: 200 }); } });
  assert.equal(await p.pairing("mira@acme.test", "member", "olivia@acme.test"), "ABCD-EFGH-JKLM");
  assert.equal(seen.url, "https://team.example.test/api/cloud/pairing");
  const h = seen.init.headers, body = seen.init.body;
  assert.equal(h["x-omb-cloud-signature"], `v1=${cloudRequestSignature(SECRET, h["x-omb-cloud-timestamp"], h["x-omb-cloud-nonce"], "POST", "/api/cloud/pairing", body)}`);
  assert.deepEqual(JSON.parse(body).member, { email: "mira@acme.test", role: "member", invitedBy: "olivia@acme.test" });
  assert.deepEqual(JSON.parse(body).team, { id: "acme", name: "Acme" });
});

test("policy fingerprint is key-order independent (server/cloud-team-policy.ts teamPolicyFingerprint)", () => {
  const a = policyFingerprint({ schema: 1, limits: { remoteAccess: "off", allowedEngines: ["claude"] } });
  const b = policyFingerprint({ limits: { allowedEngines: ["claude"], remoteAccess: "off" }, schema: 1 });
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{16}$/);
});
