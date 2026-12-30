#!/bin/sh
# Saves the database and uploaded files to ./backups. Run it daily from cron, and copy the results to another machine.
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
stamp=$(date +%Y-%m-%d_%H%M)
docker compose exec -T db pg_dump -U tadhkira -Fc tadhkira > "backups/$stamp.dump.part" # a failed backup never looks like a good one
mv "backups/$stamp.dump.part" "backups/$stamp.dump"
docker compose exec -T web tar -cf - -C /data . > "backups/$stamp-files.tar.part"
mv "backups/$stamp-files.tar.part" "backups/$stamp-files.tar"
find backups -type f -mtime +30 -delete
echo "Saved backups/$stamp.dump"
# Restore: docker compose exec -T db pg_restore -U tadhkira -d tadhkira --clean --if-exists < backups/NAME.dump
