// Email sign-in codes: 8 digits, one use, 10 minutes, 5 tries. The answer to "send me a code" is the same whether or
// not the address has access, so the form does not reveal who is in the workspace.
import { randomInt } from "node:crypto";
import { email as emailOf, fail, rateLimiter, sameHash, sha256, token } from "./util.mjs";

const TTL_MS = 10 * 60_000;

export function createCodes({ config, store, mailer, now = Date.now }) {
  const challenges = new Map();
  const limit = rateLimiter(now);
  const allowed = (role, audience) => (audience === "admin" ? role === "owner" || role === "admin" : Boolean(role));

  return {
    async start(rawEmail, audience, ip) {
      const address = emailOf(rawEmail);
      limit(`start-ip:${ip}`, 20, 10 * 60_000);
      limit(`start-email:${address}`, 3, 10 * 60_000);
      for (const [id, c] of challenges) if (c.until <= now() || (c.email === address && c.audience === audience)) challenges.delete(id);
      if (challenges.size > 5_000) fail(503, "Sign-in is busy. Try again shortly.");
      const id = token();
      if (allowed(store.roleOf(address), audience)) {
        if (!mailer) fail(503, "Email sign-in is not configured on this server. Ask an admin for a sign-in link.");
        const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
        const where = audience === "admin" ? `${config.teamName} administration` : config.teamName;
        await mailer.send({ to: address, subject: `Your ${where} sign-in code`,
          text: `Your code to sign in to ${where} is:\n\n    ${code.slice(0, 4)} ${code.slice(4)}\n\nIt works once, for 10 minutes, at ${config.publicUrl}/${audience}\nDo not share it. If you did not ask for it, ignore this email.\n` });
        challenges.set(id, { email: address, audience, hash: sha256(`${id}:${code}`), tries: 0, until: now() + TTL_MS });
      }
      return { challenge: id, message: "If this address has access, we sent it a sign-in code. Check your inbox and spam folder." };
    },
    verify(challenge, rawCode, audience, ip) {
      limit(`verify-ip:${ip}`, 30, 10 * 60_000);
      const code = typeof rawCode === "string" ? rawCode.replace(/[\s-]/g, "") : "";
      const c = typeof challenge === "string" ? challenges.get(challenge) : null;
      const bad = () => fail(401, "That code is not valid or has expired. Ask for a new one.");
      if (!c || c.audience !== audience || c.until <= now()) bad();
      c.tries++;
      if (c.tries > 5) { challenges.delete(challenge); bad(); }
      if (!/^\d{8}$/.test(code) || !sameHash(sha256(`${challenge}:${code}`), c.hash)) bad();
      challenges.delete(challenge);
      const role = store.roleOf(c.email);
      if (!allowed(role, audience)) fail(403, "Your access changed. Ask an admin.");
      return { email: c.email, role };
    },
  };
}
