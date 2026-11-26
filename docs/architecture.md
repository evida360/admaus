# Architecture

## Pieces

| Service | Image | Role |
|---|---|---|
| `omb` | upstream `ghcr.io/milind-soni/openmausbot`, unmodified | The MausBot app and API, started with `OMB_CLOUD_ROLE=team` |
| `admin` | the same image, running `admin/src/main.mjs` on its Node.js | admaus: sign-in pages, admin panel, the Admin side of the protocol |
| `edge` | `caddy` | TLS and routing on one public origin |
| `model-bridge` (optional) | `caddy` | Loopback bridge to an OpenAI-compatible model server on the host |

The server listens on Unix sockets in a shared in-memory volume (`edge`), so it has no network port of its own.
admaus listens on port 9080 inside the Compose network only.

## One origin

`OMB_CLOUD_ADMIN_URL` must be an exact `https://` origin. admaus sets it to the deployment's **public** origin. That gives
two things:

1. **Links work.** The server builds a few links from its Admin address and shows them to people, such as the
   "sign in again" address of a team session (`/cloud/team/<id>`), the team page (`/cloud`) and "Invite someone"
   (`/cloud/team/<id>/people?do=invite`). The edge sends `/cloud/*` to admaus, which redirects each to `/team` or to the
   matching page of the admin panel. Earlier attempts used a private address here, and those links pointed people at
   a host they could not reach. That was the broken invitation link.
2. **No patches.** Nothing in the server image is replaced or rewritten.

The server reaches "its Admin" at the public address. Inside the Compose network that name resolves to the edge (a
network alias), so the calls never leave the host.

### Paths

| Path | Goes to |
|---|---|
| `/` without a MausBot session cookie | redirect to `/team` (in Team mode the app's own sign-in page only offers the team to browsers that signed in before) |
| `/team`, `/team/*` | admaus: member sign-in |
| `/admin`, `/admin/*` | admaus: admin panel |
| `/cloud/team/<id>/people…` | admaus: the admin panel's People page (the app's "Invite someone" opens its invite box) |
| `/cloud/team/<id>/<other>` | admaus: the admin panel |
| `/cloud`, `/cloud/team/<id>` | admaus: member sign-in (`/team`) |
| `/api/cloud/machines/*` | admaus: the server's signed calls (roster, rules) |
| `/api/cloud/pages/*`, `/api/bug-reports*` | admaus: `404` (Admin features this project does not implement; the server treats 404 as "not available") |
| `/hooks/*` | server webhook socket |
| everything else | the MausBot app and API |

The server itself serves none of the admaus paths. Checked against v0.1.175.

## Signing in

admaus never stores passwords. To sign someone in it asks the server, with a signed request, for a one-time pairing code
carrying a **member claim** (`{email, role}`), then redeems it:

- **`/team`**: redeemed with `cookie: true`. The server sets its own session cookie, which admaus passes to the browser,
  and the browser goes to `/`. The person now uses the normal MausBot app as that member.
- **`/admin`**: redeemed into a bearer token kept in admaus' memory. The browser gets an admaus cookie
  (`__Secure-admaus_admin`, `Path=/admin`, `HttpOnly`, `SameSite=Strict`). Panel actions that touch bots use the
  administrator's own MausBot session, so the server enforces its own permissions too.

Proof of identity is one of:

- an **8-digit code** emailed to the address (10 minutes, 5 tries, one use);
- for `/admin` only, a **server code** (`ABCD-EFGH-JKLM`, 60 bits, 10 minutes, one use), printed in the admin log at start
  or by `login-code` on the server. This is how the built-in server administrator signs in, and it needs no email;
- a **one-time link** (`/team/#ticket=…`, 7 days, one use), from an invitation email, the panel, or the CLI. The ticket is in
  the URL fragment, so it is never sent in a request line or logged by proxies. admaus stores only its SHA-256.

## Staying in the team

Every 5 minutes the server asks admaus about the people whose sessions it saw in the last hour
(`/api/cloud/machines/team-member`). admaus answers each address's current role, or `null`. A `null` ends that person's
sessions. When an admin removes someone, admaus also calls the server's `member-left` right away, so removal is
immediate.

A role change is applied by pairing the person at the new role, which ends their sessions at the old role.

## Data

| Where | What |
|---|---|
| `admin-data` volume, `/data/admaus/admaus.json` | members and roles, invitation status, ticket hashes, workspace rules |
| `omb-data` volume | everything the MausBot server keeps (bots, chats, memory, files) |
| `deploy/.env` | the shared secret, SMTP credentials, model API key |

admaus writes its file atomically under a directory lock, so the web service and CLI commands (`docker compose exec`) can
run at the same time.
