import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../src/store.mjs";

export const SECRET = "x".repeat(43);
export const config = (more = {}) => ({
  publicUrl: "https://team.example.test", coreUrl: "https://team.example.test", teamId: "acme", teamName: "Acme",
  machineId: "acme-1", secret: SECRET, dataDir: mkdtempSync(join(tmpdir(), "admaus-")), listen: { host: "127.0.0.1", port: 0 }, smtp: null, ...more,
});
export function seededStore(dir, members) {
  const store = createStore(dir);
  return store.update((data) => { for (const [email, role] of Object.entries(members)) data.members[email] = { role }; }).then(() => store);
}
export function fakeProtocol() {
  const calls = [];
  return {
    calls,
    verifyMachine: () => null,
    pairing: async (email, role) => { calls.push(["pairing", email, role]); return "CODE-1234-ABCD"; },
    memberLeft: async (email) => { calls.push(["memberLeft", email]); return { ok: true }; },
    policyChanged: async () => { calls.push(["policyChanged"]); },
  };
}
export function fakeMailer() {
  const sent = [];
  return { sent, send: async (m) => { sent.push(m); return { sentAt: "now" }; } };
}
