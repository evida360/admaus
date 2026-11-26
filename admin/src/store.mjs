// The workspace's own records: who is in it at which role, pending invitations, one-time sign-in links and the team
// rules. One JSON file, written atomically. The web service and the CLI (docker compose exec) may run at the same
// time, so every change takes a directory lock and re-reads the file first.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, ROLES } from "./util.mjs";

const EMPTY = () => ({ version: 1, members: {}, invitations: {}, tickets: {}, policy: null, policyVersion: 0 });

export function createStore(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "admaus.json");
  const lock = `${file}.lock`;

  function read() {
    if (!existsSync(file)) return EMPTY();
    const data = { ...EMPTY(), ...JSON.parse(readFileSync(file, "utf8")) };
    for (const [address, member] of Object.entries(data.members)) if (!ROLES.includes(member?.role)) delete data.members[address];
    return data;
  }
  function write(data) {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }
  let chain = Promise.resolve();
  /** Runs `change(data)` under the lock; what it returns is returned; the data is saved unless it throws. */
  function update(change) {
    const run = chain.then(async () => {
      const deadline = Date.now() + 15_000;
      for (;;) {
        try { mkdirSync(lock); break; } catch (error) {
          if (error.code !== "EEXIST") throw error;
          try { if (Date.now() - statSync(lock).mtimeMs > 60_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { /* gone */ }
          if (Date.now() > deadline) fail(409, "Another change is in progress. Try again.");
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      try {
        const data = read();
        const result = await change(data);
        write(data);
        return result;
      } finally { rmSync(lock, { recursive: true, force: true }); }
    });
    chain = run.catch(() => {});
    return run;
  }
  const roleOf = (address) => read().members[address]?.role ?? null;
  return { read, update, roleOf, file };
}

/** Owners that would remain after `address` gets `nextRole` (null: removed). */
export function ownersAfter(data, address, nextRole) {
  return Object.entries(data.members).filter(([a, m]) => (a === address ? nextRole : m.role) === "owner").length;
}
