#!/usr/bin/env node
// admaus: a self-hosted workspace Admin for OpenMausBot servers running in Team mode (OMB_CLOUD_ROLE=team).
//
//   node src/main.mjs serve                       run the web service (prints a server code for /admin)
//   node src/main.mjs login-code [email]          a one-use code for /admin (default: the server administrator)
//   node src/main.mjs add <email> <role>          add someone (owner | admin | member) and print their sign-in link
//   node src/main.mjs link <email> [team|admin]   print a one-time sign-in link (7 days) for someone already added
//   node src/main.mjs remove <email>              remove someone and end their sessions
//   node src/main.mjs list                        list the workspace's people
//   node src/main.mjs pair <email>                print a raw MausBot pairing code (scripts, debugging)
import { createServer } from "node:http";
import { loadConfig } from "./config.mjs";
import { createCodes } from "./codes.mjs";
import { createCore } from "./core.mjs";
import { createProtocol } from "./protocol.mjs";
import { createMailer } from "./smtp.mjs";
import { createStore } from "./store.mjs";
import { email as emailOf, log, role as roleOf } from "./util.mjs";
import { createWeb } from "./web.mjs";
import { createWorkspace } from "./workspace.mjs";

const config = loadConfig();
const store = createStore(config.dataDir);
const protocol = createProtocol(config);
const mailer = config.smtp ? createMailer(config.smtp) : null;
const workspace = createWorkspace({ config, store, protocol, mailer });

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "serve") {
    await workspace.ensureServerAdmin();
    const handle = createWeb({ config, store, protocol, core: createCore(config), codes: createCodes({ config, store, mailer }), workspace });
    const server = createServer((req, res) => { void handle(req, res); });
    server.requestTimeout = 30_000; server.headersTimeout = 15_000;
    server.listen(config.listen.port, config.listen.host, () => {
      log(`admaus for "${config.teamName}" listening on ${config.listen.host}:${config.listen.port}; public ${config.publicUrl} (members: /team, admins: /admin)`);
      if (!mailer) log("email is not configured: admins sign in with a server code, people with links from the admin panel");
      void workspace.newServerCode().then(({ code, expiresInMinutes }) =>
        log(`admin sign-in code for ${config.publicUrl}/admin: ${code} (one use, ${expiresInMinutes} minutes; new one: login-code)`));
    });
    for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
  } else if (command === "login-code") {
    await workspace.ensureServerAdmin();
    const { code, email, expiresInMinutes } = await workspace.newServerCode(args[0] ? emailOf(args[0]) : undefined);
    console.log(`Sign in at ${config.publicUrl}/admin with "Code from the server":\n\n    ${code}\n\nFor ${email}. One use, ${expiresInMinutes} minutes.`);
  } else if (command === "add") {
    const address = emailOf(args[0]), next = roleOf(args[1]);
    await store.update((data) => { data.members[address] ??= { role: next, addedAt: new Date().toISOString(), addedBy: "cli" }; data.members[address].role = next; });
    console.log(`${address} is ${next}.\nSign-in link (one use, 7 days): ${await workspace.newTicket(address, next === "member" ? "team" : "admin", "cli")}`);
  } else if (command === "link") {
    const address = emailOf(args[0]);
    const audience = args[1] === "admin" ? "admin" : "team";
    const current = store.roleOf(address);
    if (!current) throw new Error(`${address} is not in the workspace; use add first`);
    if (audience === "admin" && current === "member") throw new Error(`${address} is a member; admin links are for owners and admins`);
    console.log(await workspace.newTicket(address, audience, "cli"));
  } else if (command === "remove") {
    const address = emailOf(args[0]);
    await store.update((data) => {
      if (!data.members[address]) throw new Error(`${address} is not in the workspace`);
      if (data.members[address].role === "owner" && Object.values(data.members).filter((m) => m.role === "owner").length < 2) throw new Error("the workspace needs at least one owner; add another owner first");
      delete data.members[address]; delete data.invitations[address];
      for (const [hash, t] of Object.entries(data.tickets)) if (t.email === address) delete data.tickets[hash];
    });
    const left = await protocol.memberLeft(address);
    console.log(`${address} was removed and signed out (${left.sessions ?? 0} session(s) ended).`);
  } else if (command === "list") {
    for (const [address, m] of Object.entries(store.read().members)) console.log(`${m.role.padEnd(6)}  ${address}`);
  } else if (command === "pair") {
    const address = emailOf(args[0]);
    const current = store.roleOf(address);
    if (!current) throw new Error(`${address} is not in the workspace`);
    console.log(await protocol.pairing(address, current));
  } else {
    console.log("usage: main.mjs serve | login-code [email] | add <email> <owner|admin|member> | link <email> [team|admin] | remove <email> | list | pair <email>");
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message ?? String(error));
  process.exitCode = 1;
}
