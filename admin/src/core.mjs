// Calls to the MausBot server's ordinary HTTP API, the way its own app makes them. The Admin panel acts with the
// signed-in administrator's own session, so the server enforces its own permissions as well as ours.
import { fail } from "./util.mjs";

export function createCore(config, { fetchImpl = fetch } = {}) {
  const origin = config.coreUrl;
  async function request(method, path, { token, body, headers = {} } = {}) {
    const response = await fetchImpl(`${origin}${path}`, {
      method, redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { origin: config.publicUrl, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let json; try { json = JSON.parse(text); } catch { json = {}; }
    return { status: response.status, body: json, response };
  }
  async function ok(method, path, options) {
    const answer = await request(method, path, options);
    if (answer.status >= 400) fail(answer.status === 401 ? 401 : answer.status === 404 ? 404 : answer.status === 403 ? 403 : 502, typeof answer.body.error === "string" ? `MausBot: ${answer.body.error}` : `MausBot answered HTTP ${answer.status}.`);
    return answer.body;
  }
  return {
    /** Redeems a pairing code into a bearer token (for the Admin panel's calls). */
    async token(code) {
      const body = await ok("POST", "/api/auth/pair", { body: { code, label: "admaus panel" } });
      if (typeof body.token !== "string") fail(502, "MausBot returned no session.");
      return { token: body.token, session: body.session };
    },
    /** Redeems a pairing code into the browser's own MausBot session cookie, returned as Set-Cookie headers. */
    async cookie(code, label) {
      const answer = await request("POST", "/api/auth/pair", { body: { code, cookie: true, label } });
      if (answer.status !== 200) fail(502, `MausBot could not open your session (HTTP ${answer.status}).`);
      const cookies = answer.response.headers.getSetCookie?.() ?? [];
      if (!cookies.length) fail(502, "MausBot did not return a session cookie.");
      return { cookies, session: answer.body.session };
    },
    session: (token) => ok("GET", "/api/auth/session", { token }),
    people: (token) => ok("GET", "/api/team/people", { token }),
    bots: (token) => ok("GET", "/api/bots?messages=0", { token }),
    setAccess: (token, botId, access) => ok("PUT", `/api/bots/${encodeURIComponent(botId)}/access`, { token, body: access }),
    logout: (token) => request("POST", "/api/auth/logout", { token, body: {} }).catch(() => {}),
  };
}
