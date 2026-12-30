#!/bin/sh
# Saves the database, the uploaded files and their key to ./backups. Run it daily from cron, and copy the results to another machine.
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
stamp=$(date +%Y-%m-%d_%H%M)
save() { "$@" > "$out.part"; mv "$out.part" "$out"; } # a failed backup never looks like a good one
out="backups/$stamp.dump"; save docker compose exec -T db pg_dump -U tadhkira -Fc tadhkira
out="backups/$stamp-data.tar"; save docker compose exec -T web tar -cf - -C /data .
if docker compose ps --services | grep -qx files; then out="backups/$stamp-files.tar"; save docker compose exec -T web tar -cf - -C /stored-files .; fi
find backups -type f -mtime +30 -delete
echo "Saved backups/$stamp.*"
# Restore, after starting the system once:
#   docker compose exec -T db pg_restore -U tadhkira -d tadhkira --clean --if-exists < backups/NAME.dump
#   docker compose exec -T web tar -xf - -C /data < backups/NAME-data.tar
#   docker compose run --rm -T --no-deps --user root -v "$(basename "$PWD")_files:/restore" --entrypoint tar web -xf - -C /restore < backups/NAME-files.tar
#   docker compose restart
