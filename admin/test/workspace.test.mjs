import assert from "node:assert/strict";
import { test } from "node:test";
import { authorize, createWorkspace } from "../src/workspace.mjs";
import { config, fakeMailer, fakeProtocol, seededStore } from "./helpers.mjs";

const OWNER = { email: "olivia@acme.test" }, ADMIN = { email: "adam@acme.test" }, MEMBER = { email: "mira@acme.test" };
async function setup(extra = {}) {
  const cfg = config();
  const store = await seededStore(cfg.dataDir, { [OWNER.email]: "owner", [ADMIN.email]: "admin", [MEMBER.email]: "member", ...extra });
  const protocol = fakeProtocol(), mailer = fakeMailer();
  return { store, protocol, mailer, ws: createWorkspace({ config: cfg, store, protocol, mailer }) };
}
const rejects = (promise, status) => assert.rejects(promise, (e) => e.status === status);

test("authorize: the permission table", () => {
  const owner = { email: "o@x.io", role: "owner" }, admin = { email: "a@x.io", role: "admin" }, member = { email: "m@x.io", role: "member" };
  assert.doesNotThrow(() => authorize(owner, "z@x.io", "admin", "owner"));
  assert.doesNotThrow(() => authorize(admin, "z@x.io", null, "member"));
  assert.doesNotThrow(() => authorize(admin, "z@x.io", "member", null));
  assert.throws(() => authorize(admin, "z@x.io", null, "admin"), (e) => e.status === 403);
  assert.throws(() => authorize(admin, "z@x.io", "member", "admin"), (e) => e.status === 403);
  assert.throws(() => authorize(admin, "z@x.io", "admin", null), (e) => e.status === 403);
  assert.throws(() => authorize(admin, "z@x.io", "owner", "member"), (e) => e.status === 403);
  assert.throws(() => authorize(member, "z@x.io", null, "member"), (e) => e.status === 403);
  assert.throws(() => authorize(owner, "o@x.io", "owner", "admin"), (e) => e.status === 409);
});

test("roles are read from the store on every action, not from the session", async () => {
  const { ws, store } = await setup();
  await store.update((d) => { d.members[ADMIN.email].role = "member"; });
  await rejects(ws.invite({ ...ADMIN, role: "admin" }, "new@acme.test", "member"), 403);
});

test("an admin invites members only; an owner invites anyone", async () => {
  const { ws, mailer } = await setup();
  const r = await ws.invite(ADMIN, "new@acme.test", "member");
  assert.equal(r.role, "member");
  assert.match(r.link, /^https:\/\/team\.example\.test\/team\/#ticket=[A-Za-z0-9_-]{43}$/);
  assert.equal(mailer.sent.at(-1).to, "new@acme.test");
  assert.ok(mailer.sent.at(-1).text.includes(r.link));
  await rejects(ws.invite(ADMIN, "boss@acme.test", "admin"), 403);
  assert.equal((await ws.invite(OWNER, "boss@acme.test", "admin")).role, "admin");
  await rejects(ws.invite(OWNER, "boss@acme.test", "member"), 409);
});

test("role changes: admins cannot touch admins or owners; nobody changes themselves; one owner always stays", async () => {
  const { ws, protocol } = await setup();
  await rejects(ws.changeRole(ADMIN, MEMBER.email, "admin"), 403);
  await rejects(ws.changeRole(ADMIN, OWNER.email, "member"), 403);
  await rejects(ws.changeRole(OWNER, OWNER.email, "admin"), 409);
  await ws.changeRole(OWNER, MEMBER.email, "admin");
  assert.deepEqual(protocol.calls.at(-1), ["pairing", MEMBER.email, "admin"], "a pairing at the new role ends old-role sessions");
  await ws.changeRole(OWNER, ADMIN.email, "owner");
  await ws.changeRole({ email: ADMIN.email }, OWNER.email, "member");
  // ADMIN is now the only owner: an admin cannot demote them, and they cannot demote themselves.
  await rejects(ws.changeRole({ email: MEMBER.email }, ADMIN.email, "member"), 403);
  await rejects(ws.changeRole({ email: ADMIN.email }, ADMIN.email, "member"), 409);
});

test("removal tells the server, and an admin can remove members only", async () => {
  const { ws, protocol, store } = await setup();
  await rejects(ws.remove(ADMIN, OWNER.email), 403);
  await rejects(ws.remove(MEMBER, ADMIN.email), 403);
  await ws.remove(ADMIN, MEMBER.email);
  assert.deepEqual(protocol.calls.at(-1), ["memberLeft", MEMBER.email]);
  assert.equal(store.roleOf(MEMBER.email), null);
});

test("a failed server call rolls the change back", async () => {
  const { ws, protocol, store } = await setup();
  protocol.memberLeft = async () => { throw Object.assign(new Error("down"), { status: 502 }); };
  await rejects(ws.remove(OWNER, MEMBER.email), 502);
  assert.equal(store.roleOf(MEMBER.email), "member");
  protocol.pairing = async () => { throw Object.assign(new Error("down"), { status: 502 }); };
  await rejects(ws.changeRole(OWNER, MEMBER.email, "admin"), 502);
  assert.equal(store.roleOf(MEMBER.email), "member");
});

test("sign-in links work once, follow the current role, and die with the membership", async () => {
  const { ws, store } = await setup();
  const raw = (link) => link.split("#ticket=")[1];
  const { link } = await ws.signInLink(OWNER, MEMBER.email);
  assert.deepEqual(await ws.redeemTicket(raw(link), "team"), { email: MEMBER.email, role: "member" });
  await rejects(ws.redeemTicket(raw(link), "team"), 401);

  const second = await ws.signInLink(OWNER, MEMBER.email);
  await store.update((d) => { d.members[MEMBER.email].role = "admin"; });
  assert.equal((await ws.redeemTicket(raw(second.link), "team")).role, "admin");

  const third = await ws.signInLink(OWNER, ADMIN.email);
  await ws.remove(OWNER, ADMIN.email);
  await rejects(ws.redeemTicket(raw(third.link), "team"), 401);
  await rejects(ws.redeemTicket("short", "team"), 401);
});

test("admin-audience links refuse members", async () => {
  const { ws } = await setup();
  const raw = (await ws.newTicket(MEMBER.email, "admin", "cli")).split("#ticket=")[1];
  await rejects(ws.redeemTicket(raw, "admin"), 403);
});

test("only owners change the rules, and invalid rules are refused", async () => {
  const { ws, protocol } = await setup();
  await rejects(ws.setPolicy(ADMIN, { schema: 1, limits: {} }), 403);
  await rejects(ws.setPolicy(OWNER, { schema: 2, limits: {} }), 400);
  await rejects(ws.setPolicy(OWNER, { schema: 1, limits: { allowedEngines: ["bad engine"] } }), 400);
  const r = await ws.setPolicy(OWNER, { schema: 1, limits: { allowedEngines: ["claude"] } });
  assert.match(r.policy.fingerprint, /^[0-9a-f]{16}$/);
  assert.deepEqual(protocol.calls.at(-1), ["policyChanged"]);
});

test("server administrator: built in once, always owner, signs in with a one-use server code, cannot be managed from the panel", async () => {
  const { ws, store } = await setup();
  const address = await ws.ensureServerAdmin();
  assert.match(address, /^server-admin-[0-9a-f]{16}@admaus\.invalid$/);
  assert.equal(await ws.ensureServerAdmin(), address, "created once");
  assert.equal(store.roleOf(address), "owner");
  const { code, email } = await ws.newServerCode();
  assert.equal(email, address);
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.deepEqual(await ws.redeemServerCode(code.toLowerCase().replace(/-/g, " ")), { email: address, role: "owner" }, "case and separators do not matter");
  await rejects(ws.redeemServerCode(code), 401, "one use");
  await rejects(ws.redeemServerCode("nope"), 400);
  await rejects(ws.changeRole(OWNER, address, "member"), 409);
  await rejects(ws.remove(OWNER, address), 409);
  // a named admin can get a server code too; a member cannot
  assert.equal((await ws.redeemServerCode((await ws.newServerCode(ADMIN.email)).code)).role, "admin");
  await rejects(ws.newServerCode(MEMBER.email), 400);
  // a code dies if the person stops being an admin before using it
  const later = await ws.newServerCode(ADMIN.email);
  await store.update((d) => { d.members[ADMIN.email].role = "member"; });
  await rejects(ws.redeemServerCode(later.code), 403);
});
