// Shared by /team and /admin: JSON calls, a tiny element helper, icons, and the sign-in card (laid out like the
// MausBot app's own sign-in page).
export async function api(method, path, body) {
  const response = await fetch(path, {
    method, credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let data = {};
  try { data = await response.json(); } catch { /* empty */ }
  if (!response.ok) throw Object.assign(new Error(data.error || `Something went wrong (HTTP ${response.status}). Try again.`), { status: response.status });
  return data;
}

export function h(tag, props = {}, ...children) {
  const svg = ["svg", "path", "circle", "rect", "line", "polyline"].includes(tag);
  const el = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.setAttribute("class", v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (!svg && k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// Lucide icons (ISC licence, https://lucide.dev), the icon set the MausBot app uses.
const ICONS = {
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75", { circle: [9, 7, 4] }],
  bot: ["M12 8V4H8", "M2 14h2", "M20 14h2", "M15 13v2", "M9 13v2", { rect: [4, 8, 16, 12, 2] }],
  shield: ["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"],
  external: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  logout: ["m16 17 5-5-5-5", "M21 12H9", "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"],
};
export function icon(name) {
  const parts = ICONS[name].map((p) => typeof p === "string" ? h("path", { d: p })
    : p.circle ? h("circle", { cx: p.circle[0], cy: p.circle[1], r: p.circle[2] })
    : h("rect", { x: p.rect[0], y: p.rect[1], width: p.rect[2], height: p.rect[3], rx: p.rect[4] }));
  return h("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, parts);
}

/** Renders the sign-in card into `root`; calls onSignedIn(result) after a code or a one-time link works.
 * With `serverCode`, the card also offers signing in with a code shown on the server. */
export function signIn(root, { base, title, subtitle, foot, onSignedIn, serverCode = false, startWithServerCode = false }) {
  const ticket = new URLSearchParams(location.hash.slice(1)).get("ticket");
  const presetEmail = new URLSearchParams(location.search).get("email") ?? "";
  const box = h("div", { class: "am-signin" });
  root.replaceChildren(h("main", { class: "am-center" }, box));
  const status = h("div", { role: "alert" });
  const head = (lede) => [h("h1", { class: "am-title" }, title), h("p", { class: "am-lede" }, lede ?? subtitle)];
  // Drop a used ticket from the address, but keep a section like "#people/invite" for after sign-in.
  const done = (result) => { history.replaceState(null, "", location.pathname + (ticket ? "" : location.hash)); onSignedIn(result); };
  const fail = (error) => status.replaceChildren(h("p", { class: "am-error" }, error.message));
  const footer = () => (foot ? h("p", { class: "am-foot" }, foot) : "");

  if (ticket) {
    box.replaceChildren(h("p", { role: "status", class: "am-title" }, "Signing you in…"), status);
    api("POST", `${base}/api/ticket`, { ticket }).then(done, (error) => {
      history.replaceState(null, "", location.pathname);
      emailStep();
      fail(error);
    });
    return;
  }
  (startWithServerCode ? serverStep : emailStep)();

  function emailStep() {
    const input = h("input", { id: "am-email", class: "am-input", type: "email", name: "email", required: true, autocomplete: "email", value: presetEmail, placeholder: "you@company.com" });
    const button = h("button", { type: "submit", class: "am-submit" }, "Email me a code");
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault(); button.disabled = true; status.replaceChildren();
      try { codeStep(input.value.trim(), await api("POST", `${base}/api/code`, { email: input.value })); }
      catch (error) { fail(error); button.disabled = false; }
    } }, h("label", { class: "am-label", for: "am-email" }, "Email"), input, status, button);
    box.replaceChildren(...head(), form,
      serverCode ? h("button", { type: "button", class: "am-textlink", onclick: serverStep }, "Use a code from the server instead") : "", footer());
    input.focus();
  }
  function codeStep(address, started) {
    const input = h("input", { id: "am-otp", class: "am-input am-code", inputmode: "numeric", autocomplete: "one-time-code", required: true, maxlength: 9, placeholder: "1234 5678" });
    const button = h("button", { type: "submit", class: "am-submit" }, "Sign in");
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault(); button.disabled = true; status.replaceChildren();
      try { done(await api("POST", `${base}/api/verify`, { challenge: started.challenge, code: input.value })); }
      catch (error) { fail(error); button.disabled = false; }
    } }, h("label", { class: "am-label", for: "am-otp" }, `Code sent to ${address}`), input, status, button);
    box.replaceChildren(...head(started.message), form,
      h("button", { type: "button", class: "am-textlink", onclick: emailStep }, "Use a different email"), footer());
    input.focus();
  }
  function serverStep() {
    const input = h("input", { id: "am-server-code", class: "am-input am-code", required: true, autocomplete: "off", autocapitalize: "characters", spellcheck: false, maxlength: 20, placeholder: "ABCD-EFGH-JKLM" });
    const button = h("button", { type: "submit", class: "am-submit" }, "Sign in");
    const form = h("form", { onsubmit: async (e) => {
      e.preventDefault(); button.disabled = true; status.replaceChildren();
      try { done(await api("POST", `${base}/api/server-code`, { code: input.value })); }
      catch (error) { fail(error); button.disabled = false; }
    } }, h("label", { class: "am-label", for: "am-server-code" }, "Code from the server"), input, status, button);
    box.replaceChildren(...head("The admin service prints a code when it starts. For a new one, run on the server:"),
      h("code", { class: "am-cmd" }, "docker compose exec admin node /srv/admaus/src/main.mjs login-code"),
      form, h("button", { type: "button", class: "am-textlink", onclick: emailStep }, "Sign in with email instead"), footer());
    input.focus();
  }
}
