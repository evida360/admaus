# admaus

**A self-hosted workspace admin for [OpenMausBot](https://github.com/milind-soni/OpenMausBot) servers in Team mode.**

The open-source OpenMausBot server already contains a full multi-person workspace: owners, admins and members,
per-bot sharing (No access / Can view / Can chat / Can edit), private chats that even admins cannot read, and
members' own bots. That mode (`OMB_CLOUD_ROLE=team`) expects an external "Admin" service that signs people in and
answers who is still in the team. admaus is that service, for your own server:

- **`/team`** – members sign in with their work email (one-time code) or an invitation link.
- **`/admin`** – owners and admins sign in with their email **or with a code from the server**, then invite people,
  change roles, remove people, decide who can use each bot, and set workspace rules. A built-in *server administrator*
  (no email needed) is always there to get you started.
- **No changes to OpenMausBot.** admaus runs the unmodified upstream image next to it and speaks the server's own
  signed protocol. Nothing from the server's source-available `enterprise/` directory is used or bypassed.
- **Looks like MausBot.** The pages load the running app's own stylesheet, so they share its font (Geist), skins,
  colours and buttons, and follow the person's skin choice. Sign-in mirrors the app's sign-in page; the admin panel
  mirrors its Settings.
- **No dependencies.** Plain Node.js (it runs on the server image's own Node), a ~100-line SMTP client, vanilla JS
  pages. Easy to audit.

> [!NOTE]
> admaus is an independent project, not affiliated with OpenMausBot or its maintainer. See [NOTICE](NOTICE).

## How it fits together

```
                       https://team.example.com
                                 │
                         ┌───────┴────────┐
                         │  edge (Caddy)  │  one origin, one certificate
                         └───┬────────┬───┘
     /team /admin /cloud/*   │        │   everything else
     /api/cloud/machines/*   │        │   (the MausBot app and API)
                     ┌───────┴──┐  ┌──┴──────────────────┐
                     │  admaus  │  │ OpenMausBot server  │
                     │          │◄─┤ OMB_CLOUD_ROLE=team │  roster + rules (signed)
                     │          ├─►│                     │  pairing, member-left (signed)
                     └──────────┘  └─────────────────────┘
```

The server's Admin address (`OMB_CLOUD_ADMIN_URL`) is set to the same public origin, so every link the server shows
people (for example "sign in again") lands on `/team`. Details: [docs/architecture.md](docs/architecture.md).

## Quick start

Needs Docker with Compose, a domain name and a TLS certificate for it.

```bash
git clone https://github.com/evida360/admaus.git && cd admaus/deploy
./setup.sh                      # creates .env with a fresh shared secret
$EDITOR .env                    # DOMAIN, PORT, TEAM_*, optional ADMAUS_SMTP_*
cp /path/to/fullchain.pem /path/to/privkey.pem tls/
docker compose up -d
```

Then open `https://DOMAIN:PORT/admin`, choose **Use a code from the server** and enter the code from the admin log
(`docker compose logs admin`), or get a fresh one:

```bash
docker compose exec admin node /srv/admaus/src/main.mjs login-code
```

You are now the server administrator. Invite yourself and your team by email from the panel.

Everything else, including certificates by DNS-01, a local model server and upgrades, is in
[docs/deployment.md](docs/deployment.md).

## Roles

| | Owner | Admin | Member |
|---|:-:|:-:|:-:|
| Sign in to the workspace (`/team`) | ✓ | ✓ | ✓ |
| Open the admin panel (`/admin`), by email code or server code | ✓ | ✓ | – |
| Invite, re-invite, remove **members** | ✓ | ✓ | – |
| Invite, promote, demote, remove **admins and owners** | ✓ | – | – |
| Decide who can use each bot | ✓ | ✓ | – |
| Change workspace rules | ✓ | view | – |
| Change their own role or remove themselves | – | – | – |

The built-in server administrator is always an owner and is managed only on the server, so the workspace always has one. Roles are re-read on every request, so a change applies at once, and
a role change ends the person's MausBot sessions at the old role. Full rules: [docs/roles.md](docs/roles.md).

## Compatibility

Tested with OpenMausBot **v0.1.175**. The Admin protocol is internal to OpenMausBot and may change between releases:
pin `OMB_IMAGE` and run the checks below before upgrading.

## Development

```bash
cd admin
npm test                                                     # unit tests, no network
docker compose exec admin node /srv/admaus/scripts/e2e.mjs   # against a running deployment
```

The end-to-end script adds temporary `e2e-*@admaus.test` people and bots, checks what each role can see and do
through the public edge, and removes them again.

## Documentation

- [Architecture](docs/architecture.md)
- [Protocol](docs/protocol.md): the signed calls between admaus and the server
- [Roles and permissions](docs/roles.md)
- [Deployment](docs/deployment.md)
- [Security](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [راهنمای فارسی](README.fa.md)

## License

[Apache License 2.0](LICENSE), the same license as the OpenMausBot server.
