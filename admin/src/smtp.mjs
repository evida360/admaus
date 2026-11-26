// A small SMTP client for one plain-text message at a time: implicit TLS (smtps://, port 465) or STARTTLS
// (smtp://, port 587; plain SMTP is refused unless the mail server is on this machine). AUTH PLAIN when the URL has a
// user. No dependencies.
import net from "node:net";
import tls from "node:tls";
import { randomBytes } from "node:crypto";

const CRLF = "\r\n";
const addressOf = (from) => (/<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from)?.[1] ?? from).trim();
const noBreaks = (value, name) => { if (/[\r\n]/.test(value)) throw new Error(`${name} must be one line`); return value; };
// RFC 2047 for non-ASCII header text
const headerText = (value) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`);
const wrap76 = (b64) => b64.replace(/.{1,76}/g, "$&\r\n");

export function buildMessage({ from, to, subject, text, date = new Date(), host = "admaus.local" }) {
  noBreaks(from, "from"); noBreaks(to, "to"); noBreaks(subject, "subject");
  return [
    `From: ${from}`, `To: ${to}`, `Subject: ${headerText(subject)}`, `Date: ${date.toUTCString()}`,
    `Message-ID: <${randomBytes(12).toString("hex")}@${host}>`, "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "",
    wrap76(Buffer.from(text.replace(/\r?\n/g, CRLF), "utf8").toString("base64")),
  ].join(CRLF);
}

function reader(socket) {
  let buffer = "", lines = [], waiting = null, failure = null;
  const pump = () => {
    if (!waiting) return;
    if (failure) { const w = waiting; waiting = null; w.reject(failure); return; }
    const end = lines.findIndex((l) => /^\d{3} /.test(l) || /^\d{3}$/.test(l));
    if (end < 0) return;
    const reply = lines.splice(0, end + 1);
    const w = waiting; waiting = null;
    w.resolve({ code: Number(reply.at(-1).slice(0, 3)), text: reply.map((l) => l.slice(4)).join("\n") });
  };
  const onData = (chunk) => { buffer += chunk.toString("utf8"); const parts = buffer.split(CRLF); buffer = parts.pop(); lines.push(...parts); pump(); };
  const onError = (error) => { failure = error; pump(); };
  socket.on("data", onData); socket.on("error", onError); socket.on("close", () => onError(new Error("SMTP connection closed")));
  return {
    next: () => new Promise((resolve, reject) => { waiting = { resolve, reject }; pump(); }),
    detach: () => { socket.off("data", onData); socket.off("error", onError); },
  };
}

export function createMailer({ url, from }, { timeoutMs = 20_000 } = {}) {
  const u = new URL(url);
  const secure = u.protocol === "smtps:";
  if (!secure && u.protocol !== "smtp:") throw new Error("ADMAUS_SMTP_URL must start with smtps:// or smtp://");
  const host = u.hostname, port = Number(u.port || (secure ? 465 : 587));
  const local = ["localhost", "127.0.0.1", "::1"].includes(host);
  const user = decodeURIComponent(u.username), pass = decodeURIComponent(u.password);
  const sender = addressOf(from);

  return {
    async send({ to, subject, text }) {
      noBreaks(to, "to");
      let socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
      socket.setTimeout(timeoutMs, () => socket.destroy(new Error("SMTP timed out")));
      let r = reader(socket);
      const expect = async (codes, what) => {
        const reply = await r.next();
        if (!codes.includes(reply.code)) throw new Error(`SMTP ${what} refused: ${reply.code} ${reply.text.split("\n")[0].slice(0, 120)}`);
        return reply;
      };
      const cmd = async (line, codes, what) => { socket.write(line + CRLF); return expect(codes, what); };
      try {
        await expect([220], "greeting");
        let ehlo = await cmd("EHLO admaus", [250], "EHLO");
        if (!secure) {
          if (/(^|\n)STARTTLS\b/i.test(ehlo.text)) {
            await cmd("STARTTLS", [220], "STARTTLS");
            r.detach();
            socket = tls.connect({ socket, servername: host });
            await new Promise((ok, no) => { socket.once("secureConnect", ok); socket.once("error", no); });
            socket.setTimeout(timeoutMs, () => socket.destroy(new Error("SMTP timed out")));
            r = reader(socket);
            ehlo = await cmd("EHLO admaus", [250], "EHLO");
          } else if (!local) {
            throw new Error("the mail server does not offer STARTTLS; use smtps:// or a server that encrypts");
          }
        }
        if (user) await cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`, "utf8").toString("base64")}`, [235], "AUTH");
        await cmd(`MAIL FROM:<${sender}>`, [250], "MAIL FROM");
        await cmd(`RCPT TO:<${to}>`, [250, 251], "RCPT TO");
        await cmd("DATA", [354], "DATA");
        const message = buildMessage({ from, to, subject, text, host: sender.split("@")[1] }).replace(/^\./gm, "..");
        await cmd(`${message}${CRLF}.`, [250], "message");
        socket.write(`QUIT${CRLF}`);
        return { sentAt: new Date().toISOString() };
      } finally {
        setTimeout(() => socket.destroy(), 500).unref();
      }
    },
  };
}
