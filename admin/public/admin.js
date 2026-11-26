import { api, h, icon, signIn } from "./common.js";

const root = document.getElementById("root");
const ROLES = ["member", "admin", "owner"];
const ROLE_LABEL = { owner: "Owner", admin: "Admin", member: "Member" };
const LEVELS = { none: "No access", view: "Can view", chat: "Can chat", edit: "Can edit" };
const SECTIONS = [["people", "People", "users"], ["bots", "Bot access", "bot"], ["rules", "Rules", "shield"]];
let me = null;

start();

async function start() {
  try { me = await api("GET", "/admin/api/me"); shell(); }
  catch (error) {
    if (error.status !== 401) { root.replaceChildren(h("main", { class: "am-center" }, h("p", { class: "am-error" }, error.message))); return; }
    const options = await api("GET", "/admin/api/sign-in").catch(() => ({ email: true, setUp: true }));
    signIn(root, {
      base: "/admin",
      title: "Workspace admin",
      subtitle: "Owners and admins sign in with their email.",
      serverCode: true,
      // A fresh install has no administrator with an email yet: the owner signs in with the server's code.
      startWithServerCode: !options.setUp || !options.email,
      foot: ["Not an admin? ", h("a", { href: "/team/" }, "Sign in to the workspace")],
      onSignedIn: () => start(),
    });
  }
}

function banner(text, kind = "") { return h("div", { class: `am-banner ${kind}`, role: kind === "error" ? "alert" : "status" }, text); }
function initials(text) { return (text.replace(/@.*/, "").match(/[A-Za-z0-9]/g) ?? ["?"]).slice(0, 2).join("").toUpperCase(); }

function shell() {
  const main = h("main", { class: "am-main" });
  const nav = h("nav", { class: "am-nav", "aria-label": "Admin" },
    h("div", { class: "am-brand" }, h("img", { src: "/app-icon.svg", alt: "" }),
      h("div", {}, h("div", { class: "am-brand-name" }, me.team.name), h("div", { class: "am-brand-sub" }, "Workspace admin"))),
    SECTIONS.map(([id, label, glyph]) => h("button", { class: "am-navrow", "data-section": id, onclick: () => show(id) }, icon(glyph), label)),
    h("div", { class: "am-nav-spacer" }),
    h("button", { class: "am-navrow", onclick: openApp }, icon("external"), "Open workspace"),
    h("button", { class: "am-navrow", onclick: async () => { await api("POST", "/admin/api/logout", {}).catch(() => {}); location.reload(); } }, icon("logout"), "Sign out"),
    h("div", { class: "am-who" }, `${me.serverAdmin ? "Server administrator" : me.email} · ${ROLE_LABEL[me.role]}`));
  root.replaceChildren(h("div", { class: "am-shell" }, nav, main));
  const show = (id, action) => {
    for (const b of nav.querySelectorAll("[data-section]")) {
      if (b.dataset.section === id) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
    history.replaceState(null, "", `#${id}`);
    ({ people, bots, rules })[id](main, action).catch((error) => {
      if (error.status === 401) return start();
      main.replaceChildren(banner(error.message, "error"));
    });
  };
  // "#people/invite": the MausBot app's "Invite someone" link (via /cloud/team/<id>/people?do=invite).
  const [section, action] = location.hash.slice(1).split("/");
  show(SECTIONS.some(([id]) => id === section) ? section : "people", action);
}

async function openApp(e) {
  const button = e.currentTarget; button.disabled = true;
  try { location.assign((await api("POST", "/admin/api/open-app", {})).redirect || "/"); }
  catch (error) { button.disabled = false; if (error.status === 401) start(); else alert(error.message); }
}

const canManage = (target) => !target.serverAdmin && target.email !== me.email && (me.permissions.manageAdmins || target.role === "member");
const roleChoices = () => (me.permissions.manageAdmins ? ROLES : ["member"]);
const roleSelect = (value, choices, props = {}) => h("select", { class: "am-select", ...props }, choices.map((r) => h("option", { value: r, selected: r === value }, ROLE_LABEL[r])));

function linkBanner(out, text, link) {
  const field = h("input", { class: "am-field", readOnly: true, value: link, onfocus: (e) => e.target.select() });
  out.replaceChildren(h("div", { class: "am-banner ok" }, text,
    h("div", { class: "am-copy" }, field, h("button", { class: "ui-button ui-button-md", onclick: async () => { try { await navigator.clipboard.writeText(link); } catch { field.select(); } } }, "Copy"))));
}

async function people(main, action) {
  main.replaceChildren(h("p", { class: "am-muted" }, "Loading…"));
  const out = h("div");
  const list = h("div", { class: "am-card" });
  const email = h("input", { class: "am-field", type: "email", required: true, placeholder: "name@company.com", "aria-label": "Email" });
  const role = roleSelect("member", roleChoices(), { "aria-label": "Role" });
  const mail = h("input", { type: "checkbox", checked: true });
  const invite = h("form", { class: "am-invite", onsubmit: async (e) => {
    e.preventDefault(); out.replaceChildren();
    try {
      const r = await api("POST", "/admin/api/members", { email: email.value, role: role.value, sendEmail: mail.checked });
      const said = r.delivery.status === "sent" ? `Invitation emailed to ${r.email}.` : r.delivery.status === "failed" ? `The email to ${r.email} failed (${r.delivery.reason}). Send them this link instead.` : `Send ${r.email} this link.`;
      linkBanner(out, `${said} It signs them in once, within 7 days.`, r.link);
      email.value = "";
      await render();
    } catch (error) { out.replaceChildren(banner(error.message, "error")); }
  } }, email, role, h("label", { class: "am-check" }, mail, "Email the invitation"), h("button", { class: "ui-button ui-button-primary", type: "submit" }, "Invite"));

  async function render(rows) {
    rows ??= (await api("GET", "/admin/api/members")).members;
    list.replaceChildren(...rows.map(row));
  }
  function row(m) {
    const manageable = canManage(m);
    const select = roleSelect(m.role, manageable && roleChoices().includes(m.role) ? roleChoices() : ROLES, { disabled: !manageable, "aria-label": `Role of ${m.email}`, onchange: async () => {
      try { await api("PATCH", `/admin/api/members/${encodeURIComponent(m.email)}`, { role: select.value }); out.replaceChildren(banner(`${m.email} is now ${ROLE_LABEL[select.value].toLowerCase()}. Their sessions at the old role ended.`, "ok")); await render(); }
      catch (error) { select.value = m.role; out.replaceChildren(banner(error.message, "error")); }
    } });
    const status = m.signedIn ? h("span", { class: "am-status ok" }, "Signed in") : h("span", { class: "am-status" }, m.invitation?.acceptedAt ? "Link used" : m.invitation?.status === "sent" ? "Invited" : m.invitation?.status === "failed" ? "Email failed" : "Not signed in yet");
    const actions = manageable ? [
      h("button", { class: "ui-button ui-button-sm", onclick: async () => { try { linkBanner(out, `One-time sign-in link for ${m.email}, valid 7 days:`, (await api("POST", `/admin/api/members/${encodeURIComponent(m.email)}/link`, {})).link); } catch (error) { out.replaceChildren(banner(error.message, "error")); } } }, "Sign-in link"),
      h("button", { class: "ui-button ui-button-sm", onclick: async () => { try { const r = await api("POST", `/admin/api/members/${encodeURIComponent(m.email)}/resend`, {}); linkBanner(out, r.delivery.status === "sent" ? `Invitation sent again to ${m.email}.` : `The email was not sent (${r.delivery.reason ?? "email is off"}). Send this link instead:`, r.link); await render(); } catch (error) { out.replaceChildren(banner(error.message, "error")); } } }, "Resend"),
      h("button", { class: "ui-button ui-button-sm am-danger", onclick: async () => {
        const typed = prompt(`Remove ${m.email}?\n\nThey are signed out at once, their private chats and files are deleted, and bots they look after go back to the team.\n\nType their email to confirm:`);
        if (typed === null) return;
        try { await api("DELETE", `/admin/api/members/${encodeURIComponent(m.email)}`, { confirm: typed.trim().toLowerCase() }); out.replaceChildren(banner(`${m.email} was removed and signed out.`, "ok")); await render(); }
        catch (error) { out.replaceChildren(banner(error.message, "error")); }
      } }, "Remove"),
    ] : [h("span", { class: "am-muted" }, m.email === me.email ? "You" : m.serverAdmin ? "Signs in with a server code" : "Owners manage admins")];
    const name = m.serverAdmin ? "Server administrator" : m.name ?? m.email;
    const sub = m.serverAdmin ? "Built in · no email" : m.name ? m.email : null;
    return h("div", { class: "am-row" },
      h("div", { class: "am-avatar", "aria-hidden": "true" }, m.serverAdmin ? "S" : initials(m.name ?? m.email)),
      h("div", { class: "am-row-main" }, h("div", { class: "am-row-title", title: name }, name), sub ? h("div", { class: "am-row-sub" }, sub) : "", h("div", {}, status)),
      h("div", { class: "am-row-end" }, select, actions));
  }

  main.replaceChildren(
    h("h1", { class: "am-page-title" }, "People"),
    h("p", { class: "am-page-sub" }, me.permissions.manageAdmins ? "Invite people and choose what they can do. Members use the workspace; admins also manage members; owners manage everyone." : "Invite and manage members. Owners manage admins and owners."),
    out,
    h("section", { class: "am-group" }, h("h2", { class: "am-group-title" }, "Invite"), h("div", { class: "am-card" }, invite)),
    h("section", { class: "am-group" }, h("h2", { class: "am-group-title" }, "Everyone in the workspace"), list));
  await render();
  if (action === "invite") { email.focus(); email.scrollIntoView({ block: "center" }); }
}

async function bots(main) {
  main.replaceChildren(h("p", { class: "am-muted" }, "Loading…"));
  const [{ bots: all }, { members }] = await Promise.all([api("GET", "/admin/api/bots"), api("GET", "/admin/api/members")]);
  const out = h("div");
  const people = members.filter((m) => !m.serverAdmin);
  const shared = all.filter((b) => b.access && !b.personal);
  const rows = shared.map((bot) => {
    const everyone = h("select", { class: "am-select", "aria-label": `Everyone's access to ${bot.name}` }, Object.entries(LEVELS).map(([v, l]) => h("option", { value: v, selected: bot.access.everyone === v }, l)));
    const added = { ...bot.access.people };
    const chips = h("div", { class: "am-chips" });
    const draw = () => chips.replaceChildren(...Object.entries(added).map(([email, level]) => h("span", { class: "am-chip" }, `${email} · ${LEVELS[level]}`,
      h("button", { "aria-label": `Remove ${email}`, onclick: () => { delete added[email]; draw(); } }, "×"))));
    draw();
    const who = h("select", { class: "am-select", "aria-label": "Person" }, h("option", { value: "" }, "Add a person…"), people.map((m) => h("option", { value: m.email }, m.email)));
    const level = h("select", { class: "am-select", "aria-label": "Level" }, ["view", "chat", "edit"].map((v) => h("option", { value: v }, LEVELS[v])));
    const save = h("button", { class: "ui-button ui-button-md ui-button-primary", onclick: async () => {
      save.disabled = true;
      try { await api("PUT", `/admin/api/bots/${encodeURIComponent(bot.id)}/access`, { everyone: everyone.value, people: added }); out.replaceChildren(banner(`Saved who can use ${bot.name}.`, "ok")); }
      catch (error) { out.replaceChildren(banner(error.message, "error")); }
      save.disabled = false;
    } }, "Save");
    return h("div", { class: "am-row" },
      h("div", { class: "am-avatar", "aria-hidden": "true" }, initials(bot.name)),
      h("div", { class: "am-row-main" },
        h("div", { class: "am-row-title" }, bot.name), bot.title ? h("div", { class: "am-row-sub" }, bot.title) : "",
        chips,
        h("div", { class: "am-row-end am-add" }, who, level, h("button", { class: "ui-button ui-button-sm", onclick: () => { if (who.value) { added[who.value] = level.value; who.value = ""; draw(); } } }, "Add"))),
      h("div", { class: "am-row-end" }, h("span", { class: "am-muted" }, "Everyone"), everyone, save));
  });
  main.replaceChildren(
    h("h1", { class: "am-page-title" }, "Bot access"),
    h("p", { class: "am-page-sub" }, "Each person gets the higher of what everyone gets and their own level. Owners and admins can always edit a bot. Everyone's own MausBot is theirs alone and isn't listed."),
    out,
    shared.length ? h("div", { class: "am-card" }, rows) : h("div", { class: "am-card pad am-muted" }, "No shared bots yet."));
}

async function rules(main) {
  const { policy, canEdit } = await api("GET", "/admin/api/rules");
  const out = h("div");
  const area = h("textarea", { class: "am-rules", spellcheck: false, readOnly: !canEdit, "aria-label": "Rules" }, JSON.stringify(policy?.document ?? { schema: 1, limits: {} }, null, 2));
  const save = h("button", { class: "ui-button ui-button-primary", disabled: !canEdit, onclick: async () => {
    let document; try { document = JSON.parse(area.value); } catch { out.replaceChildren(banner("That isn't valid JSON. Check the brackets and quotes.", "error")); return; }
    try { const r = await api("PUT", "/admin/api/rules", { document }); out.replaceChildren(banner(`Rules saved (version ${r.policy?.version ?? "–"}). Bots follow them from their next step.`, "ok")); }
    catch (error) { out.replaceChildren(banner(error.message, "error")); }
  } }, "Save rules");
  const clear = h("button", { class: "ui-button", disabled: !canEdit, onclick: async () => {
    try { await api("PUT", "/admin/api/rules", { document: null }); area.value = JSON.stringify({ schema: 1, limits: {} }, null, 2); out.replaceChildren(banner("Rules cleared. Nothing is restricted.", "ok")); }
    catch (error) { out.replaceChildren(banner(error.message, "error")); }
  } }, "Clear rules");
  main.replaceChildren(
    h("h1", { class: "am-page-title" }, "Rules"),
    h("p", { class: "am-page-sub" }, canEdit
      ? "Limits for every bot in the workspace: allowedEngines, allowedApps, allowedMcpServers (\"team\" means only what admins add), allowedComputers (cloudDesktop, vps, memberComputer), remoteAccess (\"allowed\" or \"off\"), requireFreshPolicy. Leave a key out to allow everything."
      : "Only owners can change the rules."),
    out, h("div", { class: "am-card pad" }, area, h("div", { class: "am-actions" }, save, clear)));
}
