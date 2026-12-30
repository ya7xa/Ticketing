#!/bin/sh
# Builds and starts everything. The first run writes .env with random passwords.
#   ./start-docker.sh                      on this computer
#   ./start-docker.sh tickets.example.com  on a server, with HTTPS
set -eu
cd "$(dirname "$0")"
secret() { od -An -tx1 -N24 /dev/urandom | tr -d ' \n'; }
if [ ! -f .env ]; then
  umask 077
  cp .env.example .env
  { echo; echo "# Written by start-docker.sh"; echo "POSTGRES_PASSWORD=$(secret)"; echo "MAIL_SECRET=$(secret)"
    if [ $# -gt 0 ]; then echo "DOMAIN=$1"; echo "PUBLIC_URL=https://$1"; echo "SETUP_TOKEN=$(secret)"; echo "TRUST_PROXY=true"; fi; } >> .env
fi
if grep -q '^DOMAIN=.' .env; then
  if ! grep -q '^SMTP_HOST=.' .env; then
    echo "Fill in the SMTP lines in .env first: sign-in codes and invitations are sent by email. Then run this again."
    exit 1
  fi
  docker compose --profile https up -d --build --wait --scale mailbox=0
  echo "Ready at $(grep '^PUBLIC_URL=https' .env | tail -1 | cut -d= -f2)"
  echo "Your setup token for the first page is in .env (SETUP_TOKEN)."
else
  docker compose up -d --build --wait
  echo "Ready at http://localhost:3000"
fi
