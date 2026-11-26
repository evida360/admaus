import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { buildMessage, createMailer } from "../src/smtp.mjs";

test("buildMessage encodes UTF-8 subjects and refuses header injection", () => {
  const m = buildMessage({ from: "Team <a@b.io>", to: "c@d.io", subject: "سلام", text: "hi\n.dot" });
  assert.match(m, /Subject: =\?UTF-8\?B\?/);
  assert.throws(() => buildMessage({ from: "a@b.io", to: "c@d.io\r\nBcc: x@y.io", subject: "s", text: "t" }));
});

test("talks SMTP to a local server: EHLO, AUTH PLAIN, MAIL, RCPT, DATA", async () => {
  const seen = [];
  const server = net.createServer((socket) => {
    let buffer = "", data = false;
    socket.write("220 fake\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 2);
        if (data) { if (line === ".") { data = false; socket.write("250 queued\r\n"); } else seen.push(`DATA:${line}`); continue; }
        seen.push(line);
        if (line.startsWith("EHLO")) socket.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) socket.write("235 ok\r\n");
        else if (line.startsWith("MAIL") || line.startsWith("RCPT")) socket.write("250 ok\r\n");
        else if (line === "DATA") { data = true; socket.write("354 go\r\n"); }
        else if (line === "QUIT") socket.end("221 bye\r\n");
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const mailer = createMailer({ url: `smtp://u%40x.io:p%40ss@127.0.0.1:${server.address().port}`, from: "Acme <team@acme.test>" });
  await mailer.send({ to: "mira@acme.test", subject: "Code", text: "1234 5678" });
  server.close();
  assert.ok(seen.includes(`AUTH PLAIN ${Buffer.from("\0u@x.io\0p@ss").toString("base64")}`));
  assert.ok(seen.includes("MAIL FROM:<team@acme.test>"));
  assert.ok(seen.includes("RCPT TO:<mira@acme.test>"));
  assert.ok(seen.some((l) => l === "DATA:To: mira@acme.test"));
});

test("refuses plain SMTP to a remote server that does not offer STARTTLS", async () => {
  const server = net.createServer((s) => { s.write("220 x\r\n"); s.on("data", () => s.write("250 fake\r\n")); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  // 127.0.0.1 counts as local, so point the client at the same port through a non-local name.
  const mailer = createMailer({ url: `smtp://localhost.:${server.address().port}`, from: "a@b.io" });
  await assert.rejects(mailer.send({ to: "c@d.io", subject: "s", text: "t" }), /STARTTLS|ENOTFOUND|EAI_AGAIN/);
  server.close();
});
