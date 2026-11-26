# Deployment

All commands run in `deploy/`. Nothing is installed on the host besides what Docker pulls. Removing everything takes one
command: `docker compose down -v`, then delete the folder.

## 1. Configure

```bash
./setup.sh        # writes .env (chmod 600) with a fresh BOOTSTRAP_SECRET
```

Edit `.env`:

| Key | Notes |
|---|---|
| `OMB_IMAGE` | Pin a release, for example `ghcr.io/milind-soni/openmausbot:v0.1.175`. Never `latest`. |
| `DOMAIN`, `PORT` | Public address `https://DOMAIN:PORT`. Any free port works. 443 is the friendliest. |
| `TEAM_ID`, `TEAM_NAME`, `MACHINE_ID` | Changing them later signs everyone out. |
| `ADMAUS_SMTP_URL`, `ADMAUS_SMTP_FROM` | For sign-in codes and invitations. `smtps://…:465` or `smtp://…:587` (STARTTLS is required unless the mail server is local). URL-encode the user and password. Leave both empty to work with one-time links only. |
| `TZ` | The server's time zone. |

## 2. Certificate

Put `fullchain.pem` and `privkey.pem` for `DOMAIN` in `deploy/tls/`. The edge reads them and does not run ACME itself.

If ports 80/443 are reachable from the internet, any ACME client works. If they are not (for example inbound traffic
from abroad is filtered), use DNS-01 with the bundled certbot profile:

```bash
docker compose --profile certbot run --rm certbot
# add the TXT record it prints at your DNS provider, wait until it resolves, press Enter
cp -L letsencrypt/config/live/$DOMAIN/fullchain.pem letsencrypt/config/live/$DOMAIN/privkey.pem tls/
docker compose restart edge
```

Renew the same way before the certificate expires (Let's Encrypt: 90 days).

## 3. Start

```bash
docker compose up -d
docker compose ps                     # omb and admin become "healthy"
docker compose logs admin | tail      # "admaus for … listening", the owner hint if there is none yet
```

### First sign-in

admaus creates a built-in **server administrator** (an owner with no email) on first start and prints a code:

```
admin sign-in code for https://team.example.com/admin: ABCD-EFGH-JKLM (one use, 10 minutes; new one: login-code)
```

Open `/admin`, choose **Use a code from the server**, and enter it. For a new code at any time:

```bash
docker compose exec admin node /srv/admaus/src/main.mjs login-code            # the server administrator
docker compose exec admin node /srv/admaus/src/main.mjs login-code you@x.com  # a named owner or admin
```

Anyone who can run commands on the server can sign in this way, so that is the security boundary. Admins with an email
address can also sign in with an emailed code once SMTP is configured.

## 4. A model server on the host (optional)

The MausBot server accepts plain-HTTP model endpoints only on loopback. `compose.model-bridge.yaml` adds a tiny bridge
for an OpenAI-compatible server on the Docker host:

```bash
# .env
COMPOSE_FILE=compose.yaml:compose.model-bridge.yaml
MODEL_UPSTREAM=172.17.0.1:8090        # or host.docker.internal:8090
OPENAI_COMPAT_API_KEY=...
```

Bots can then use the server's "OpenAI-compatible" engine. People can also sign in to Claude, Codex and others from the
app as usual.

## CLI

```bash
docker compose exec admin node /srv/admaus/src/main.mjs <command>
```

| Command | Does |
|---|---|
| `login-code [email]` | A one-use code for `/admin` (10 minutes). Without an email: the server administrator |
| `list` | People and roles |
| `add <email> <owner\|admin\|member>` | Add someone (or change their role) and print a one-time link |
| `link <email> [team\|admin]` | A new one-time link for someone already added |
| `remove <email>` | Remove someone and end their sessions |
| `pair <email>` | A raw MausBot pairing code, for scripts |

## Checks

```bash
docker compose exec admin node /srv/admaus/scripts/e2e.mjs
```

It runs about 20 role and routing checks through the public address with temporary `e2e-*@admaus.test` people, then
removes them. Run it after every upgrade.

## Upgrading OpenMausBot

1. Read the release notes for changes to Team mode or the Cloud contract.
2. Change `OMB_IMAGE`, then `docker compose up -d`.
3. Run the e2e checks. If something fails, set the old tag back and `docker compose up -d`.

Back up the volumes first:

```bash
for v in omb-data admin-data; do docker run --rm -v admaus_$v:/v:ro -v "$PWD":/b --entrypoint tar "$(grep ^OMB_IMAGE .env | cut -d= -f2)" -czf /b/$v-$(date +%F).tar.gz -C /v .; done
```

## Known limits

- **Bot sandbox.** OpenMausBot runs bot turns in a bubblewrap sandbox only when the image ships `bwrap` and the host allows
  user namespaces. Older images report `bot box: off (no-bwrap)`. Newer images and an AppArmor profile on the host are
  needed to turn it on. See the server's `docs/bot-box.md`.
- **The secret is in the environment** of both containers. The server warns about this. Its `cloud-home-start` launcher
  reads secrets from a file descriptor instead. admaus also accepts `ADMAUS_SECRET_FILE`.
- **Not implemented:** away-email digests, Slack relay, phone push through the Admin, published pages, and bug reports.
  The server works without them.
- **Panel sessions live in memory.** Restarting `admin` signs administrators out of the panel, not out of the app.
