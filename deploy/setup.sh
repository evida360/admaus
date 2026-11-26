#!/bin/sh
# One-time setup in deploy/: creates .env from .env.example with a fresh shared secret.
# Needs only a POSIX shell and openssl (or /dev/urandom); nothing is installed.
set -eu
cd "$(dirname "$0")"
if [ -f .env ]; then echo ".env already exists; edit it instead." >&2; exit 1; fi
if command -v openssl >/dev/null 2>&1; then
  SECRET=$(openssl rand -base64 48 | tr '+/' '-_' | tr -d '=\n')
else
  SECRET=$(head -c 48 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')
fi
umask 077
sed "s|^BOOTSTRAP_SECRET=.*|BOOTSTRAP_SECRET=$SECRET|" .env.example > .env
grep -q "^UID_GID=" .env || echo "UID_GID=$(id -u):$(id -g)" >> .env
mkdir -p tls letsencrypt
echo "Created .env with a new BOOTSTRAP_SECRET."
echo "Next: set DOMAIN, PORT, TEAM_* (and SMTP if you want email) in .env, put the certificate in ./tls, then: docker compose up -d"
