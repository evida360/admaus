#!/usr/bin/env node
// End-to-end check against a running deployment, through its public edge. Run inside the admin container:
//   docker compose exec admin node /srv/admaus/scripts/e2e.mjs
// It adds four temporary people (e2e-*@admaus.test) and two bots, checks what each role can see and do, then removes
// them again. Real members and bots are not touched.
import { loadConfig } from "../src/config.mjs";
import { createCore } from "../src/core.mjs";
import { createProtocol } from "../src/protocol.mjs";
import { createStore } from "../src/store.mjs";
import { createWorkspace } from "../src/workspace.mjs";

const config = loadConfig();
const store = createStore(config.dataDir);
const protocol = createProtocol(config);
const core = createCore(config);
const workspace = createWorkspace({ config, store, protocol, mailer: null });
const BASE = config.publicUrl;
const P = { owner: "e2e-owner@admaus.test", admin: "e2e-admin@admaus.test", member: "e2e-member@admaus.test", other: "e2e-other@admaus.test", invited: "e2e-invited@admaus.test" };
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

async function http(method, path, { body, cookie, token, origin = BASE } = {}) {
  const response = await fetch(`${BASE}${path}`, { method, redirect: "manual", headers: {
    ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  let json = {}; try { json = await response.clone().json(); } catch { /* not json */ }
  return { status: response.status, body: json, headers: response.headers };
}
const ticket = async (email, audience) => (await workspace.newTicket(email, audience, "e2e")).split("#ticket=")[1];
const cookieOf = (r) => (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
const tokenFor = async (email) => (await core.token(await protocol.pairing(email, store.roleOf(email)))).token;
const botNames = async (token) => ((await http("GET", "/api/bots?messages=0", { token })).body.bots ?? []).map((b) => b.name);

const made = [];
try {
  await store.update((d) => { for (const [k, e] of Object.entries(P)) if (k !== "invited") d.members[e] = { role: k === "other" ? "member" : k, addedBy: "e2e" }; });

  // Routing
  check("/team and /admin pages are served", (await http("GET", "/team/")).status === 200 && (await http("GET", "/admin/")).status === 200);
  const cloud = await http("GET", "/cloud/team/anything");
  check("links the server builds (/cloud/team/...) go to /team", cloud.status === 302 && cloud.headers.get("location") === "/team", `${cloud.status} ${cloud.headers.get("location")}`);
  check("the MausBot app still answers on /", (await http("GET", "/api/health")).body.app === "openmausbot");

  // Sign-in by audience
  const memberTeam = await http("POST", "/team/api/ticket", { body: { ticket: await ticket(P.member, "team") } });
  const memberCookie = cookieOf(memberTeam);
  const memberSession = await http("GET", "/api/auth/session", { cookie: memberCookie });
  check("a member signs in on /team and gets their own MausBot session", memberTeam.status === 200 && memberSession.body.team?.role === "member", JSON.stringify(memberSession.body.team ?? memberTeam.body));
  const memberPanel = await http("POST", "/admin/api/ticket", { body: { ticket: await ticket(P.member, "team") } });
  check("a member cannot open the admin panel", memberPanel.status === 403, `HTTP ${memberPanel.status}`);
  const owner = cookieOf(await http("POST", "/admin/api/ticket", { body: { ticket: await ticket(P.owner, "admin") } }));
  const admin = cookieOf(await http("POST", "/admin/api/ticket", { body: { ticket: await ticket(P.admin, "admin") } }));
  const me = await http("GET", "/admin/api/me", { cookie: admin });
  check("owner and admin open the panel; the panel knows the admin's limits", owner.includes("admaus_admin") && me.body.role === "admin" && me.body.permissions?.manageAdmins === false, JSON.stringify(me.body.permissions));
  check("the panel refuses cross-site writes", (await http("POST", "/admin/api/members", { cookie: owner, origin: "https://evil.example", body: { email: P.invited, role: "member" } })).status === 403);

  // Admin limits
  check("an admin cannot invite an admin", (await http("POST", "/admin/api/members", { cookie: admin, body: { email: P.invited, role: "admin", sendEmail: false } })).status === 403);
  const invited = await http("POST", "/admin/api/members", { cookie: admin, body: { email: P.invited, role: "member", sendEmail: false } });
  check("an admin invites a member and gets a /team link", invited.status === 200 && invited.body.link?.startsWith(`${BASE}/team/#ticket=`), invited.body.link ?? invited.body.error);
  const invitedLogin = await http("POST", "/team/api/ticket", { body: { ticket: invited.body.link?.split("#ticket=")[1] } });
  check("the invitation link signs the invitee in, once", invitedLogin.status === 200 && (await http("POST", "/team/api/ticket", { body: { ticket: invited.body.link?.split("#ticket=")[1] } })).status === 401);
  check("an admin cannot promote a member", (await http("PATCH", `/admin/api/members/${encodeURIComponent(P.member)}`, { cookie: admin, body: { role: "admin" } })).status === 403);
  check("an admin cannot demote the owner", (await http("PATCH", `/admin/api/members/${encodeURIComponent(P.owner)}`, { cookie: admin, body: { role: "member" } })).status === 403);
  check("an admin cannot change the rules", (await http("PUT", "/admin/api/rules", { cookie: admin, body: { document: null } })).status === 403);
  check("nobody changes their own role", (await http("PATCH", `/admin/api/members/${encodeURIComponent(P.owner)}`, { cookie: owner, body: { role: "admin" } })).status === 409);

  // Bots and access
  const ownerToken = await tokenFor(P.owner);
  const shared = await http("POST", "/api/bots", { token: ownerToken, body: { name: "E2E Shared", title: "e2e", visibility: "everyone" } });
  const secret = await http("POST", "/api/bots", { token: ownerToken, body: { name: "E2E Private", title: "e2e" } });
  if (shared.body.bot) made.push(shared.body.bot.id);
  if (secret.body.bot) made.push(secret.body.bot.id);
  let memberToken = await tokenFor(P.member);
  let seen = await botNames(memberToken);
  check("a member sees the shared bot and not the private one", seen.includes("E2E Shared") && !seen.includes("E2E Private"), seen.join(", "));
  const listed = await http("GET", "/admin/api/bots", { cookie: admin });
  check("the panel lists bots with their sharing", (listed.body.bots ?? []).some((b) => b.name === "E2E Private" && b.access), `HTTP ${listed.status}`);
  const shareBad = await http("PUT", `/admin/api/bots/${secret.body.bot?.id}/access`, { cookie: admin, body: { everyone: "none", people: { "stranger@else.test": "view" } } });
  check("only workspace members can be added to a bot", shareBad.status === 400);
  const share = await http("PUT", `/admin/api/bots/${secret.body.bot?.id}/access`, { cookie: admin, body: { everyone: "none", people: { [P.member]: "view" } } });
  seen = await botNames(memberToken);
  check("an admin shares a bot at Can view; the member sees it", share.status === 200 && seen.includes("E2E Private"), `HTTP ${share.status}`);
  check("Can view cannot write", (await http("POST", `/api/bots/${secret.body.bot?.id}/messages`, { token: memberToken, body: { text: "hi" } })).status === 403);

  // Role change and removal take effect at once
  const promoted = await http("PATCH", `/admin/api/members/${encodeURIComponent(P.member)}`, { cookie: owner, body: { role: "admin" } });
  check("an owner promotes a member", promoted.status === 200);
  check("the member's old-role sessions ended", (await http("GET", "/api/bots?messages=0", { token: memberToken })).status === 401 && (await http("GET", "/api/auth/session", { cookie: memberCookie })).body.kind !== "session");
  const otherToken = await tokenFor(P.other);
  const removed = await http("DELETE", `/admin/api/members/${encodeURIComponent(P.other)}`, { cookie: admin, body: { confirm: P.other } });
  check("an admin removes a member; their session ends", removed.status === 200 && (await http("GET", "/api/bots?messages=0", { token: otherToken })).status === 401, `HTTP ${removed.status}`);
  await store.update((d) => { d.members[P.admin].role = "member"; });
  check("an admin demoted to member loses the panel at once", (await http("GET", "/admin/api/me", { cookie: admin })).status === 401);
} catch (error) {
  check("no unexpected error", false, error.stack ?? String(error));
} finally {
  try {
    const t = await tokenFor(P.owner);
    for (const id of made) await http("DELETE", `/api/bots/${id}`, { token: t });
  } catch { /* best effort */ }
  for (const e of Object.values(P)) {
    if (!store.roleOf(e)) continue;
    await protocol.memberLeft(e).catch(() => {});
    await store.update((d) => { delete d.members[e]; delete d.invitations[e]; for (const [h, t] of Object.entries(d.tickets)) if (t.email === e) delete d.tickets[h]; });
  }
  console.log(`\ncleaned up: ${made.length} bot(s), test people removed`);
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exitCode = failed ? 1 : 0;
