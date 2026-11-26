# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting on this repository
("Security" → "Report a vulnerability"). We aim to answer within a week.

Vulnerabilities in the OpenMausBot server itself belong to [that project](https://github.com/milind-soni/OpenMausBot/security).

## Design notes

- **Secrets.** The shared HMAC secret signs everything between admaus and the server. Anyone with it can sign in as
  anyone. Keep `deploy/.env` at mode 600 and out of version control (`.gitignore` covers it).
- **Signatures.** Requests in both directions are HMAC-SHA256 over method, path, timestamp, nonce and body hash, with a
  ±5 minute window and a nonce replay cache. Each server→Admin route has its own context string, so a signature for one
  route is not valid for another.
- **Sign-in.** No passwords. Email codes are 8 digits, single use, 10 minutes, 5 attempts, and rate-limited per IP and per
  address. The "send me a code" answer is the same whether or not the address has access. One-time links are 256-bit
  random tickets, stored only as SHA-256, carried in the URL fragment, valid once for 7 days, and dead as soon as the person
  leaves the workspace. Server codes for `/admin` are 60-bit, one use, 10 minutes, rate-limited, and readable only by
  whoever can read the admin log or run commands on the server.
- **Sessions.** The admin panel cookie is `__Secure-`, `HttpOnly`, `SameSite=Strict`, `Path=/admin`. It lasts 1 hour
  idle and 12 hours at most. Every state-changing request must carry `Origin` equal to the public origin.
- **Authorization** is checked on every request against the stored role, never against the session's role at sign-in.
- **Pages** are served with a strict Content-Security-Policy (`script-src 'self'`, no inline scripts or styles),
  `frame-ancestors 'none'` and `no-referrer`.
- **Least privilege towards the server.** Bot-sharing changes go through the administrator's own MausBot session, so
  the server's own permission checks apply as well.
- **Exposure.** Only the edge publishes a port. admaus and the server are reachable only through it.
