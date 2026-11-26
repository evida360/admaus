import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createCodes } from "../src/codes.mjs";
import { createWeb } from "../src/web.mjs";
import { createWorkspace } from "../src/workspace.mjs";
import { config, fakeMailer, fakeProtocol, seededStore } from "./helpers.mjs";

const ORIGIN = "https://team.example.test";
let server, base, mailer, protocol, store, cfg;
const core = {
  calls: [],
  async token() { return { token: "core-token" }; },
  async cookie(code) { this.calls.push(["cookie", code]); return { cookies: ["omb_session=abc; Path=/; HttpOnly; Secure"] }; },
  async people() { return { people: [{ email: "mira@acme.test", name: "Mira" }] }; },
  async bots() { return { bots: [{ id: "b1", name: "Support", access: { everyone: "chat", people: {} } }, { id: "b2", name: "MausBot", defaultBot: { person: "x" } }] }; },
  async setAccess(_t, id, access) { this.calls.push(["access", id, access]); return { bot: { id, access } }; },
  async logout() {},
};

before(async () => {
  cfg = config();
  store = await seededStore(cfg.dataDir, { "olivia@acme.test": "owner", "adam@acme.test": "admin", "mira@acme.test": "member" });
  protocol = fakeProtocol(); mailer = fakeMailer();
  const workspace = createWorkspace({ config: cfg, store, protocol, mailer });
  const handle = createWeb({ config: cfg, store, protocol, core, codes: createCodes({ config: cfg, store, mailer }), workspace });
  server = createServer((q, s) => void handle(q, s));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const call = (method, path, body, headers = {}) => fetch(`${base}${path}`, { method, redirect: "manual",
  headers: { origin: ORIGIN, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const lastCode = () => /(\d{4}) (\d{4})/.exec(mailer.sent.at(-1).text).slice(1).join("");
async function adminCookie(email) {
  const started = await (await call("POST", "/admin/api/code", { email })).json();
  const verified = await call("POST", "/admin/api/verify", { challenge: started.challenge, code: lastCode() });
  assert.equal(verified.status, 200, await verified.clone().text());
  return verified.headers.get("set-cookie").split(";")[0];
}

test("pages and redirects: /team and /admin pages, /cloud links from the server go to /team", async () => {
  assert.equal((await call("GET", "/team/")).status, 200);
  assert.equal((await call("GET", "/admin/")).status, 200);
  assert.equal((await call("GET", "/team")).headers.get("location"), "/team/");
  assert.equal((await call("GET", "/team?email=a%40b.io")).headers.get("location"), "/team/?email=a%40b.io");
  assert.equal((await call("GET", "/cloud/team/acme")).headers.get("location"), "/team");
  assert.equal((await call("GET", "/cloud/team/acme/people?do=invite")).headers.get("location"), "/admin/#people/invite", "the app's Invite someone");
  assert.equal((await call("GET", "/cloud/team/acme/people?do=seats")).headers.get("location"), "/admin/#people");
  assert.equal((await call("GET", "/cloud/team/acme/connections")).headers.get("location"), "/admin/");
  assert.equal((await call("GET", "/cloud")).headers.get("location"), "/team");
  assert.equal((await call("GET", "/team/assets/common.js")).status, 200);
  const traversal = await call("GET", "/team/assets/../src/main.mjs");
  assert.ok(traversal.status !== 200 && !(await traversal.text()).includes("import"), "source files are never served");
  assert.equal((await call("GET", "/team/assets/nope.js")).status, 404);
  assert.equal((await call("GET", "/admin/join?email=a%40b.io")).headers.get("location"), "/team/?email=a%40b.io", "old invitation links");
  assert.equal((await call("GET", "/admin/old-page")).headers.get("location"), "/admin/");
  assert.equal((await call("GET", "/team/whatever")).headers.get("location"), "/team/");
  assert.equal((await call("GET", "/admin/api/nothing")).status, 401, "API paths are not redirected");
  assert.match((await call("GET", "/admin/")).headers.get("content-security-policy"), /script-src 'self'/);
});

test("cross-site writes are refused", async () => {
  const r = await call("POST", "/team/api/code", { email: "mira@acme.test" }, { origin: "https://evil.example" });
  assert.equal(r.status, 403);
});

test("members sign in on /team with an emailed code and get the MausBot session cookie", async () => {
  const started = await (await call("POST", "/team/api/code", { email: "Mira@Acme.test" })).json();
  assert.equal(mailer.sent.at(-1).to, "mira@acme.test");
  const wrong = await call("POST", "/team/api/verify", { challenge: started.challenge, code: "00000000" });
  assert.equal(wrong.status, 401);
  const ok = await call("POST", "/team/api/verify", { challenge: started.challenge, code: lastCode() });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { redirect: "/" });
  assert.match(ok.headers.get("set-cookie"), /^omb_session=abc/);
  assert.deepEqual(protocol.calls.at(-1), ["pairing", "mira@acme.test", "member"]);
});

test("unknown people get the same answer and no email", async () => {
  const before = mailer.sent.length;
  const r = await call("POST", "/team/api/code", { email: "stranger@else.io" });
  assert.equal(r.status, 200);
  assert.match((await r.json()).message, /If this address has access/);
  assert.equal(mailer.sent.length, before);
});

test("members cannot get an /admin code, and have no panel API", async () => {
  const before = mailer.sent.length;
  await call("POST", "/admin/api/code", { email: "mira@acme.test" });
  assert.equal(mailer.sent.length, before, "no admin code is emailed to a member");
  assert.equal((await call("GET", "/admin/api/members")).status, 401);
});

test("admin panel: an admin sees people, cannot promote, can manage members; an owner can", async () => {
  const admin = await adminCookie("adam@acme.test");
  const me = await (await call("GET", "/admin/api/me", undefined, { cookie: admin })).json();
  assert.deepEqual([me.role, me.permissions.manageAdmins, me.permissions.editRules], ["admin", false, false]);
  const list = await (await call("GET", "/admin/api/members", undefined, { cookie: admin })).json();
  assert.equal(list.members.find((m) => m.email === "mira@acme.test").signedIn, true);
  assert.equal((await call("PATCH", "/admin/api/members/mira%40acme.test", { role: "admin" }, { cookie: admin })).status, 403);
  assert.equal((await call("POST", "/admin/api/members", { email: "x@acme.test", role: "admin", sendEmail: false }, { cookie: admin })).status, 403);
  const invited = await call("POST", "/admin/api/members", { email: "new@acme.test", role: "member", sendEmail: false }, { cookie: admin });
  assert.equal(invited.status, 200);
  assert.match((await invited.json()).link, /^https:\/\/team\.example\.test\/team\/#ticket=/);
  assert.equal((await call("PUT", "/admin/api/rules", { document: null }, { cookie: admin })).status, 403);

  const owner = await adminCookie("olivia@acme.test");
  assert.equal((await call("PATCH", "/admin/api/members/mira%40acme.test", { role: "admin" }, { cookie: owner })).status, 200);
  assert.equal((await call("PATCH", "/admin/api/members/olivia%40acme.test", { role: "member" }, { cookie: owner })).status, 409);
  assert.equal((await call("DELETE", "/admin/api/members/new%40acme.test", { confirm: "wrong" }, { cookie: owner })).status, 400);
  assert.equal((await call("DELETE", "/admin/api/members/new%40acme.test", { confirm: "new@acme.test" }, { cookie: owner })).status, 200);
});

test("an admin demoted to member loses the panel on the next request", async () => {
  const cookie = await adminCookie("adam@acme.test");
  await store.update((d) => { d.members["adam@acme.test"].role = "member"; });
  assert.equal((await call("GET", "/admin/api/me", undefined, { cookie })).status, 401);
  await store.update((d) => { d.members["adam@acme.test"].role = "admin"; });
});

test("bot access: only current members can be added, levels are checked", async () => {
  const cookie = await adminCookie("olivia@acme.test");
  const bots = await (await call("GET", "/admin/api/bots", undefined, { cookie })).json();
  assert.deepEqual(bots.bots.map((b) => [b.name, Boolean(b.access), b.personal]), [["Support", true, false], ["MausBot", false, true]]);
  assert.equal((await call("PUT", "/admin/api/bots/b1/access", { everyone: "none", people: { "stranger@else.io": "chat" } }, { cookie })).status, 400);
  assert.equal((await call("PUT", "/admin/api/bots/b1/access", { everyone: "all", people: {} }, { cookie })).status, 400);
  assert.equal((await call("PUT", "/admin/api/bots/b1/access", { everyone: "none", people: { "mira@acme.test": "view" } }, { cookie })).status, 200);
  assert.deepEqual(core.calls.at(-1), ["access", "b1", { everyone: "none", people: { "mira@acme.test": "view" } }]);
  // adam has never signed in (the fake server only knows mira): he is introduced before the bot is shared with him
  const pairingsBefore = protocol.calls.length;
  assert.equal((await call("PUT", "/admin/api/bots/b1/access", { everyone: "none", people: { "adam@acme.test": "chat", "mira@acme.test": "view" } }, { cookie })).status, 200);
  assert.deepEqual(protocol.calls.slice(pairingsBefore), [["pairing", "adam@acme.test", "admin"]], "only the person the server hasn't met");
  assert.deepEqual(core.calls.at(-1)[0], "access");
  assert.equal((await call("PUT", "/admin/api/bots/b2/access", { everyone: "chat", people: {} }, { cookie })).status, 403, "personal MausBot");
  assert.equal((await call("PUT", "/admin/api/bots/nope/access", { everyone: "chat", people: {} }, { cookie })).status, 404);
});

test("invitation links: one use on /team; an admin's link also opens /admin", async () => {
  const owner = await adminCookie("olivia@acme.test");
  const link = (await (await call("POST", "/admin/api/members/adam%40acme.test/link", {}, { cookie: owner })).json()).link;
  const ticket = link.split("#ticket=")[1];
  const opened = await call("POST", "/admin/api/ticket", { ticket });
  assert.equal(opened.status, 200);
  assert.equal((await call("POST", "/team/api/ticket", { ticket })).status, 401, "used once");
  const memberLink = (await (await call("POST", "/admin/api/members/mira%40acme.test/link", {}, { cookie: owner })).json()).link;
  await store.update((d) => { d.members["mira@acme.test"].role = "member"; });
  assert.equal((await call("POST", "/admin/api/ticket", { ticket: memberLink.split("#ticket=")[1] })).status, 403);
});

test("the server's signed calls: roster answers each address's role or null", async () => {
  const r = await call("POST", "/api/cloud/machines/team-member", { v: 1, emails: ["olivia@acme.test", "gone@acme.test"] });
  assert.deepEqual(await r.json(), { members: { "olivia@acme.test": "owner", "gone@acme.test": null } });
  assert.equal((await call("POST", "/api/cloud/machines/team-away", {})).status, 404);
});

test("/admin accepts a code from the server, and Open workspace signs the same person in to the app", async () => {
  const workspace = createWorkspace({ config: cfg, store, protocol, mailer });
  await workspace.ensureServerAdmin();
  const { code } = await workspace.newServerCode();
  const opened = await call("POST", "/admin/api/server-code", { code });
  assert.equal(opened.status, 200);
  const cookie = opened.headers.get("set-cookie").split(";")[0];
  const me = await (await call("GET", "/admin/api/me", undefined, { cookie })).json();
  assert.deepEqual([me.serverAdmin, me.role], [true, "owner"]);
  assert.equal((await call("POST", "/admin/api/server-code", { code })).status, 401, "one use");
  const app = await call("POST", "/admin/api/open-app", {}, { cookie });
  assert.equal(app.status, 200);
  assert.match(app.headers.get("set-cookie"), /^omb_session=/);
  const list = await (await call("GET", "/admin/api/members", undefined, { cookie })).json();
  assert.equal(list.members.find((m) => m.serverAdmin).role, "owner");
});

test("the /admin sign-in page knows whether to start with the server code", async () => {
  const r = await (await call("GET", "/admin/api/sign-in")).json();
  assert.equal(typeof r.setUp, "boolean");
  assert.equal(r.email, false, "no SMTP in tests");
});

test("pages carry the MausBot skin script and the app stylesheet slot is filled (or removed)", async () => {
  const html = await (await call("GET", "/admin/")).text();
  assert.match(html, /\/admin\/assets\/skin\.js/);
  assert.ok(!html.includes("<!--APP_STYLES-->"));
  assert.match((await call("GET", "/admin/")).headers.get("content-security-policy"), /font-src 'self'/);
});
