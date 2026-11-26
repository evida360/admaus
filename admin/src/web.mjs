// HTTP routes. Behind the edge proxy this service answers:
//   /team, /team/*          members (any role) sign in to the MausBot app
//   /admin, /admin/*        owners and admins manage the workspace
//   /cloud, /cloud/*        links the MausBot server builds from its Admin address -> /team
//   /api/cloud/machines/*   the MausBot server's signed calls (roster, rules)
//   /api/cloud/pages/*, /api/bug-reports*   Admin features this project does not implement (404)
import { readFileSync } from "node:fs";
import { ACCESS_LEVELS, email as emailOf, fail, log, rateLimiter, sha256hex, token, UserError } from "./util.mjs";
import { isServerAdmin } from "./workspace.mjs";

const PUBLIC = new URL("../public/", import.meta.url);
const ASSETS = {
  "app.css": "text/css; charset=utf-8",
  "skin.js": "text/javascript; charset=utf-8",
  "team.js": "text/javascript; charset=utf-8",
  "admin.js": "text/javascript; charset=utf-8",
  "common.js": "text/javascript; charset=utf-8",
};
const PAGE_HEADERS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "cache-control": "no-store",
};
const ADMIN_COOKIE = "__Secure-admaus_admin";
const SESSION_IDLE_MS = 60 * 60_000, SESSION_MAX_MS = 12 * 60 * 60_000;

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new UserError(413, "Request too large.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
async function jsonBody(req) {
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) fail(415, "Send JSON.");
  try { return JSON.parse((await readBody(req)).toString("utf8") || "{}"); } catch (error) { if (error instanceof UserError) throw error; fail(400, "Invalid JSON."); }
}
const send = (res, status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(body)); };
/** Where a link the MausBot app builds from its Admin address (`/cloud/...`, OpenMausBot src/lib/app-links.ts) lands:
 * the team's People pages ("Invite someone", seats) and other team pages open the admin panel; the team address
 * itself ("sign in again") and anything else opens member sign-in. */
export function cloudLink(path, params) {
  const team = /^\/cloud\/team\/[^/]+(\/.*)?$/.exec(path);
  if (team?.[1]?.startsWith("/people")) return params.get("do") === "invite" ? "/admin/#people/invite" : "/admin/#people";
  if (team?.[1] && team[1] !== "/") return "/admin/";
  return "/team";
}
const clientIp = (req) => String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
const cookieValue = (req, name) => new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(String(req.headers.cookie ?? ""))?.[1] ?? null;

export function createWeb({ config, store, protocol, core, codes, workspace, now = Date.now }) {
  const sessions = new Map(); // sha256(cookie) -> { email, token, until, hardUntil }
  const limit = rateLimiter(now);

  // The pages wear the MausBot app's own stylesheet (fonts, skins, tokens, .ui-button...), read from the server's index page
  // so it always matches the running version. Cached for five minutes; without it the pages fall back to app.css alone.
  let styles = { links: "", until: 0 };
  async function appStyles() {
    if (styles.until > now()) return styles.links;
    try {
      const response = await fetch(`${config.coreUrl}/`, { headers: { accept: "text/html" }, redirect: "error", signal: AbortSignal.timeout(5_000) });
      const html = await response.text();
      const hrefs = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="(\/assets\/[A-Za-z0-9._-]+\.css)"/g)].map((m) => m[1]);
      styles = { links: hrefs.map((href) => `<link rel="stylesheet" href="${href}">`).join(""), until: now() + 5 * 60_000 };
    } catch (error) {
      log(`app stylesheet unavailable: ${error.message}`);
      styles = { links: "", until: now() + 30_000 };
    }
    return styles.links;
  }
  async function page(res, file) {
    const html = readFileSync(new URL(file, PUBLIC), "utf8").replace("<!--APP_STYLES-->", await appStyles());
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...PAGE_HEADERS });
    res.end(html);
  }
  function asset(res, name) {
    res.writeHead(200, { "content-type": ASSETS[name], "x-content-type-options": "nosniff", "cache-control": "no-cache" });
    res.end(readFileSync(new URL(name, PUBLIC)));
  }

  /** Opens the person's own MausBot session in this browser and sends them to the app. */
  async function openApp(res, person) {
    const code = await protocol.pairing(person.email, person.role);
    const { cookies } = await core.cookie(code, `${person.email} (browser)`);
    send(res, 200, { redirect: "/" }, { "set-cookie": cookies });
  }
  /** Starts an Admin panel session that acts with the administrator's own MausBot session. */
  async function openPanel(res, person) {
    const code = await protocol.pairing(person.email, person.role);
    const opened = await core.token(code);
    const id = token();
    for (const [k, s] of sessions) if (s.until <= now() || s.hardUntil <= now()) sessions.delete(k);
    sessions.set(sha256hex(id), { email: person.email, token: opened.token, until: now() + SESSION_IDLE_MS, hardUntil: now() + SESSION_MAX_MS });
    send(res, 200, { email: person.email, role: person.role }, { "set-cookie": `${ADMIN_COOKIE}=${id}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MAX_MS / 1000}` });
  }
  function panelSession(req) {
    const id = cookieValue(req, ADMIN_COOKIE);
    const key = id && sha256hex(id), s = key && sessions.get(key);
    if (!s || s.until <= now() || s.hardUntil <= now()) { if (key) sessions.delete(key); fail(401, "Sign in to continue."); }
    const role = store.roleOf(s.email);
    if (role !== "owner" && role !== "admin") { sessions.delete(key); core.logout(s.token); fail(401, "Your administrator access has ended."); }
    s.until = now() + SESSION_IDLE_MS;
    return { key, email: s.email, role, token: s.token };
  }

  async function adminApi(req, res, path) {
    const actor = panelSession(req);
    const permissions = { manageAdmins: actor.role === "owner", editRules: actor.role === "owner" };
    if (req.method === "GET" && path === "/admin/api/me") return send(res, 200, { email: actor.email, serverAdmin: isServerAdmin(actor.email), role: actor.role, permissions, team: { id: config.teamId, name: config.teamName }, publicUrl: config.publicUrl });
    // "Open workspace": the same person, signed in to the MausBot app in this browser.
    if (req.method === "POST" && path === "/admin/api/open-app") return openApp(res, { email: actor.email, role: actor.role });
    if (req.method === "POST" && path === "/admin/api/logout") {
      sessions.delete(actor.key); await core.logout(actor.token);
      return send(res, 200, { ok: true }, { "set-cookie": `${ADMIN_COOKIE}=; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
    }
    if (req.method === "GET" && path === "/admin/api/members") {
      const data = store.read();
      let people = [];
      try { people = (await core.people(actor.token)).people ?? []; } catch (error) { log(`people list unavailable: ${error.message}`); }
      const seen = new Map(people.map((p) => [String(p.email).toLowerCase(), p]));
      return send(res, 200, {
        members: Object.entries(data.members).sort(([a], [b]) => a.localeCompare(b)).map(([address, m]) => ({
          email: address, role: m.role, serverAdmin: isServerAdmin(address), addedAt: m.addedAt ?? null, addedBy: m.addedBy ?? null,
          signedIn: seen.has(address), name: seen.get(address)?.name ?? null,
          invitation: data.invitations[address] ?? null,
        })),
      });
    }
    if (req.method === "POST" && path === "/admin/api/members") {
      const body = await jsonBody(req);
      return send(res, 200, await workspace.invite(actor, body.email, body.role, { send: body.sendEmail !== false }));
    }
    const member = /^\/admin\/api\/members\/([^/]+)(\/(?:link|resend))?$/.exec(path);
    if (member) {
      const address = emailOf(decodeURIComponent(member[1]));
      if (req.method === "POST" && member[2] === "/link") return send(res, 200, await workspace.signInLink(actor, address));
      if (req.method === "POST" && member[2] === "/resend") return send(res, 200, await workspace.resend(actor, address));
      if (req.method === "PATCH" && !member[2]) return send(res, 200, await workspace.changeRole(actor, address, (await jsonBody(req)).role));
      if (req.method === "DELETE" && !member[2]) {
        if ((await jsonBody(req)).confirm !== address) fail(400, "Type the person's email to confirm.");
        return send(res, 200, await workspace.remove(actor, address));
      }
    }
    if (req.method === "GET" && path === "/admin/api/bots") {
      const bots = (await core.bots(actor.token)).bots ?? [];
      return send(res, 200, { bots: bots.map((b) => ({ id: b.id, name: b.name, title: b.title ?? "", access: b.access ?? null, yourAccess: b.yourAccess ?? null, personal: Boolean(b.defaultBot) })) });
    }
    const access = /^\/admin\/api\/bots\/([A-Za-z0-9_-]{1,128})\/access$/.exec(path);
    if (req.method === "PUT" && access) {
      workspace.actorRole(actor);
      const body = await jsonBody(req);
      // A person's own MausBot is theirs alone; the panel never re-shares it.
      const target = ((await core.bots(actor.token)).bots ?? []).find((b) => b.id === access[1]);
      if (!target) fail(404, "Bot not found.");
      if (target.defaultBot) fail(403, "A person's own MausBot cannot be shared.");
      if (!ACCESS_LEVELS.includes(body.everyone) || !body.people || typeof body.people !== "object" || Array.isArray(body.people)) fail(400, "Invalid access settings.");
      const members = store.read().members;
      const people = {};
      for (const [raw, level] of Object.entries(body.people)) {
        const address = emailOf(raw);
        if (!members[address]) fail(400, `${address} is not in the workspace.`);
        if (!["view", "chat", "edit"].includes(level)) fail(400, "Invalid access level.");
        people[address] = level;
      }
      // The server shares a bot only with people it has met (who signed in at least once). Introduce anyone it hasn't:
      // one pairing at their current role, redeemed and signed out at once.
      const met = new Set(((await core.people(actor.token)).people ?? []).map((p) => String(p.email).toLowerCase()));
      for (const address of Object.keys(people)) {
        if (met.has(address)) continue;
        const intro = await core.token(await protocol.pairing(address, members[address].role));
        await core.logout(intro.token);
      }
      const result = await core.setAccess(actor.token, access[1], { everyone: body.everyone, people });
      return send(res, 200, { access: result.bot?.access ?? null });
    }
    if (req.method === "GET" && path === "/admin/api/rules") return send(res, 200, { policy: store.read().policy, canEdit: permissions.editRules });
    if (req.method === "PUT" && path === "/admin/api/rules") return send(res, 200, await workspace.setPolicy(actor, (await jsonBody(req)).document ?? null));
    fail(404, "Not found.");
  }

  /** What the /admin sign-in page offers. "setUp": an owner or admin with a real email exists (else: server code first). */
  function signInOptions(res) {
    const members = store.read().members;
    const setUp = Object.entries(members).some(([address, m]) => !isServerAdmin(address) && (m.role === "owner" || m.role === "admin"));
    return send(res, 200, { email: Boolean(config.smtp), setUp });
  }

  async function signInApi(req, res, path, audience) {
    const ip = clientIp(req);
    const body = await jsonBody(req);
    const open = audience === "admin" ? openPanel : openApp;
    if (path === `/${audience}/api/code`) return send(res, 200, await codes.start(body.email, audience, ip));
    if (path === `/${audience}/api/verify`) return open(res, codes.verify(body.challenge, body.code, audience, ip));
    if (path === "/admin/api/server-code") {
      limit(`server-code-ip:${ip}`, 10, 10 * 60_000);
      limit("server-code-all", 60, 10 * 60_000);
      return openPanel(res, await workspace.redeemServerCode(body.code));
    }
    if (path === `/${audience}/api/ticket`) {
      // Invitation links are "team" links; an owner or admin who opens one on /admin gets the panel.
      let person;
      try { person = await workspace.redeemTicket(body.ticket, audience); }
      catch (error) { if (audience !== "admin" || error.status !== 401) throw error; person = await workspace.redeemTicket(body.ticket, "team"); if (person.role === "member") fail(403, "This link is for administrators only."); }
      return open(res, person);
    }
    fail(404, "Not found.");
  }

  async function machine(req, res, path) {
    if (req.method !== "POST") fail(404, "Not found.");
    const body = await readBody(req);
    if (path === "/api/cloud/machines/team-member") {
      const refusal = protocol.verifyMachine("omb-team-roster-v1", req.headers, body);
      if (refusal) { log(`roster check refused: ${refusal}`); return send(res, 401, { error: refusal }); }
      const emails = JSON.parse(body.toString("utf8")).emails;
      if (!Array.isArray(emails) || emails.length > 50 || emails.some((e) => typeof e !== "string")) return send(res, 400, { error: "invalid_emails" });
      const members = store.read().members;
      const answer = Object.fromEntries(emails.map((e) => [e, members[e.trim().toLowerCase()]?.role ?? null]));
      const gone = Object.values(answer).filter((r) => r === null).length;
      log(`roster check: ${emails.length} active ${emails.length === 1 ? "person" : "people"}${gone ? `, ${gone} no longer in the workspace` : ""}`);
      return send(res, 200, { members: answer });
    }
    if (path === "/api/cloud/machines/team-policy") {
      const refusal = protocol.verifyMachine("omb-team-policy-v1", req.headers, body);
      if (refusal) { log(`rules fetch refused: ${refusal}`); return send(res, 401, { error: refusal }); }
      const policy = store.read().policy ?? null;
      log(`rules fetched by the server: ${policy ? `version ${policy.version} (${policy.fingerprint})` : "none"}`);
      return send(res, 200, { policy });
    }
    return send(res, 404, { error: "not_implemented" });
  }

  return async function handle(req, res) {
    const url = new URL(req.url, config.publicUrl);
    const path = url.pathname;
    try {
      if (path === "/healthz") return send(res, 200, { ok: true });
      if (path.startsWith("/api/cloud/machines/")) return await machine(req, res, path);
      if (path.startsWith("/api/cloud/pages/") || path.startsWith("/api/bug-reports")) return send(res, 404, { error: "not_implemented" });
      if (req.method === "GET" && (path === "/cloud" || path.startsWith("/cloud/"))) { res.writeHead(302, { location: cloudLink(path, url.searchParams) }); return res.end(); }
      // Older invitation emails and remembered "sign in again" links used /admin/join?email=...
      if (req.method === "GET" && (path === "/admin/join" || path === "/admin/join/")) { res.writeHead(302, { location: `/team/${url.search}` }); return res.end(); }
      for (const audience of ["team", "admin"]) {
        if (path !== `/${audience}` && !path.startsWith(`/${audience}/`)) continue;
        if (req.method === "GET" && path === `/${audience}`) { res.writeHead(302, { location: `/${audience}/${url.search}` }); return res.end(); }
        if (req.method === "GET" && path === `/${audience}/`) return await page(res, `${audience}.html`);
        const file = path.slice(`/${audience}/assets/`.length);
        if (req.method === "GET" && path.startsWith(`/${audience}/assets/`) && Object.hasOwn(ASSETS, file)) return asset(res, file);
        if (path.startsWith(`/${audience}/api/`)) {
          // Same-origin only: browsers send Origin on every POST/PUT/PATCH/DELETE.
          if (req.method !== "GET" && req.headers.origin !== config.publicUrl) fail(403, "Cross-site request refused.");
          if (req.method === "GET" && path === "/admin/api/sign-in") return signInOptions(res);
          if (audience === "admin" && !["/admin/api/code", "/admin/api/verify", "/admin/api/ticket", "/admin/api/server-code"].includes(path)) return await adminApi(req, res, path);
          if (req.method !== "POST") fail(405, "Method not allowed.");
          return await signInApi(req, res, path, audience);
        }
        // Any other page address under /team or /admin (an old bookmark, a typo) opens that page instead of a bare 404.
        if (req.method === "GET" && !path.startsWith(`/${audience}/assets/`)) { res.writeHead(302, { location: `/${audience}/` }); return res.end(); }
        fail(404, "Not found.");
      }
      fail(404, "Not found.");
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (error instanceof UserError) return send(res, error.status, { error: error.message });
      log(`error on ${req.method} ${path}: ${error.stack ?? error}`);
      return send(res, 500, { error: "Something went wrong. Try again." });
    }
  };
}
