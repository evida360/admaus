# Protocol

The calls between admaus ("the Admin") and an OpenMausBot server in Team mode. The server defines this contract in its
open-source files `server/cloud-home.ts`, `server/cloud-team.ts`, `server/cloud-team-roster.ts` and
`server/cloud-team-policy.ts`. This page describes what admaus implements. It was checked against v0.1.175. The
contract is internal to OpenMausBot and can change in any release.

## Shared settings

| Server | admaus | Meaning |
|---|---|---|
| `OMB_CLOUD_BOOTSTRAP_SECRET` | `ADMAUS_SECRET` | HMAC key, ≥ 256 bits base64url |
| `OMB_CLOUD_MACHINE_ID` | `ADMAUS_MACHINE_ID` | identifies the server in its calls |
| `OMB_CLOUD_TEAM_ID`, `OMB_CLOUD_TEAM_NAME` | `ADMAUS_TEAM_ID`, `ADMAUS_TEAM_NAME` | the team in every member claim |
| `OMB_CLOUD_ADMIN_URL` | `ADMAUS_PUBLIC_URL` | where the server reaches the Admin (here: the public origin) |

Signatures are base64url HMAC-SHA256 values sent as `x-omb-cloud-signature: v1=<sig>`, with `x-omb-cloud-timestamp`
(Unix seconds, ±300 s) and `x-omb-cloud-nonce` (16–128 base64url characters, never reused). `bodyHash` is the base64url
SHA-256 of the exact body bytes.

## Admin → server

Signed string: `v1\n<timestamp>\n<nonce>\n<METHOD>\n<path?query>\n<bodyHash>`

| Call | Body | Answer |
|---|---|---|
| `POST /api/cloud/pairing` | `{ label, ttlSeconds, team: {id, name}, member: {email, role, invitedBy?} }` | `{ code, credential, expiresAt }`, a one-time code redeemed at `POST /api/auth/pair`. A pairing at a role ends the member's sessions at any other role. |
| `POST /api/cloud/team/member-left` | `{ email }` | `{ ok, chats, sessions, bots, ... }`. Ends the person's sessions, deletes their private chats and files, and hands back bots they looked after. |
| `POST /api/cloud/team/policy-changed` | `{}` | `{ ok }`. The server fetches the rules now instead of at its next 5-minute refresh. |

Redeeming a code: `POST /api/auth/pair` with `{ code, label }` returns `{ token, session }`. Adding `cookie: true` makes the server
set its session cookie instead. Both need an `Origin` header equal to the public origin.

## Server → Admin

Signed string: `<context>\n<machineId>\n<timestamp>\n<nonce>\n<bodyHash>`, plus header `x-omb-cloud-machine`.

| Call | Context | Body | admaus answers |
|---|---|---|---|
| `POST /api/cloud/machines/team-member` | `omb-team-roster-v1` | `{ v: 1, emails: [...] }` (≤ 50) | `{ members: { "<email>": "owner" \| "admin" \| "member" \| null } }` |
| `POST /api/cloud/machines/team-policy` | `omb-team-policy-v1` | `{ v: 1, loaded: {fingerprint, version} \| null, problem }` | `{ policy: null \| { version, fingerprint, document } }` |
| `POST /api/cloud/machines/team-away`, `/slack`, `/push/*`, `/woke`, `/api/cloud/pages/token`, `/api/bug-reports` | – | – | `404`. Not implemented; the server degrades gracefully. |

### Rules document

```json
{ "schema": 1, "limits": {
  "allowedEngines": "all" | ["claude", "codex", ...],
  "allowedApps": "all" | ["gmail", ...],
  "allowedMcpServers": "all" | "team" | ["name", ...],
  "allowedComputers": "all" | ["cloudDesktop", "vps", "memberComputer"],
  "remoteAccess": "allowed" | "off",
  "requireFreshPolicy": false
} }
```

`fingerprint` is the first 16 hex characters of the SHA-256 of the document with object keys sorted (canonical JSON).
Unknown keys are refused by both sides.
