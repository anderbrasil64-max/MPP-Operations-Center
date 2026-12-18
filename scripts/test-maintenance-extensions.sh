#!/usr/bin/env bash
# Recette sur une grappe neuve. Aucun paramètre de connexion fourni par le runner.
set -euo pipefail
cd "$(dirname "$0")/.."
image='supabase/postgres:17.6.1.142@sha256:4fa6f6d0878874033ebb9fae8c8cab2d8d40d4bca23dbd8f1a7f163909d5bbe1'
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cases=supabase/tests/maintenance
# Le récepteur de test n'utilise que la bibliothèque standard de Go.
CGO_ENABLED=0 GOENV=off GOTOOLCHAIN=local GOFLAGS= go build -trimpath -o "$tmp/recepteur" "$cases/recepteur.go"
cp "$cases/avec_extensions.sh" "$cases/01_contrats.sql" "$tmp"
cp supabase/maintenance/{20261218170304_mpp_maintenance_write_guard,retirer_garde}.sql "$tmp/"
cp supabase/tests/fixtures/alpha_0_12_8_schema.sql "$tmp/00.sql"
# Deux anciennes fonctions absentes du modèle de base restent présentes en phase 06.
sed '/^create or replace function public.creer_competition_complete_site(/,$d' \
  supabase/migrations/20260708152257_alpha_0_12_6_1_create_write_rpcs.sql > "$tmp/legacy.sql"
test "$(grep -c '^create or replace function public\.' "$tmp/legacy.sql")" -eq 2
cp supabase/migrations/20260714*.sql "$tmp/"
cp supabase/postdeploy-migrations/20260714100000_*.sql "$tmp/"
node scripts/generate-cutover-seed.mjs > "$tmp/seed.sql"
test -s "$tmp/seed.sql"
chmod 755 "$tmp" "$tmp/recepteur"
chmod 644 "$tmp/"*.sql "$tmp/avec_extensions.sh"
# Pas de montage du dépôt, de socket Docker, de port exposé ni de route externe.
for mode in off on; do
  echo "MPP-65 cron.use_background_workers=$mode"
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --pids-limit 160 --memory 1g --user postgres --entrypoint /bin/bash \
    --tmpfs /tmp:rw,nosuid,nodev,size=480m,mode=1777 \
    --mount "type=bind,src=$tmp,dst=/essai,readonly" \
    "$image" /essai/avec_extensions.sh "$mode"
done
