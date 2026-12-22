#!/usr/bin/env bash
# No external database URL, secrets or Supabase project required.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
lab=$(mktemp -d /tmp/lc-shelf.XXXXXXXX)
cleanup() {
  if [[ -f "$lab/db/postmaster.pid" ]]; then
    pg_ctl -D "$lab/db" -m fast -w stop >/dev/null || return 1
  fi
  rm -rf "$lab"
}
trap cleanup EXIT
unset PGHOSTADDR PGSERVICE PGOPTIONS PGDATABASE PGUSER PGPORT PGPASSWORD PGHOST
export PGHOST=127.0.0.1 PGUSER=pilot_owner PGDATABASE=postgres
PGPORT=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
PGPASSWORD=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
export PGPORT PGPASSWORD
printf '%s\n' "$PGPASSWORD" >"$lab/pw"
initdb -D "$lab/db" --username="$PGUSER" --pwfile="$lab/pw" --auth=scram-sha-256 --no-locale --encoding=UTF8 >"$lab/init.log"
pg_ctl -D "$lab/db" -l "$lab/pg.log" -o "-k $lab -p $PGPORT -h 127.0.0.1" -w start
db="postgresql://$PGUSER:$PGPASSWORD@127.0.0.1:$PGPORT"
export LC_PILOT_DATABASE_URL="$db/lc_pilot_test" TEST_DATABASE_URL="$db/lc_commerce_test"
export LC_TEST_MEDIA_PARENT="$lab/media"
mkdir "$lab/media"
for name in lc_commerce_test lc_pilot_test lc_pilot_restored_test lc_before_test; do createdb "$name"; done
# Match the Billing test environment inside this throwaway cluster only.
psql -X -v ON_ERROR_STOP=1 -c 'create role service_role nologin bypassrls'
manifest() {
  psql -XAtq -v ON_ERROR_STOP=1 -d "$1" -f scripts/manifest.sql
}
snapshot() {
  pg_dump -Fc -d lc_pilot_test -f "$lab/$1.dump"
  manifest lc_pilot_test >"$lab/$1.rows"
}
restore() {
  pg_restore --exit-on-error -d "$2" "$lab/$1.dump"
  manifest "$2" >"$lab/$1.restored"
  diff -u "$lab/$1.rows" "$lab/$1.restored"
}
npm run typecheck
npm run build
npm run pilot:bootstrap
psql -Xq -v ON_ERROR_STOP=1 -d lc_pilot_test -f scripts/seed.sql >"$lab/seed.log"
snapshot before
# Rehearse the exact first-install bundle, including a forced rollback, only in this fresh cluster.
psql -X -v ON_ERROR_STOP=1 -c 'drop role lc_pilot_api'
node scripts/supabase-migration.mjs >"$lab/install.sql"
psql -Xq -v ON_ERROR_STOP=1 -d lc_pilot_test -c 'begin' -f "$lab/install.sql" -c 'rollback'
test "$(psql -XAtq -d lc_pilot_test -c "select to_regnamespace('commerce') is null and to_regrole('lc_pilot_api') is null and to_regprocedure('public.shop_preview_counted_piece(text)') is null")" = "t"
manifest lc_pilot_test >"$lab/rollback.rows"
diff -u "$lab/before.rows" "$lab/rollback.rows"
psql -Xq -1 -v ON_ERROR_STOP=1 -d lc_pilot_test -f "$lab/install.sql"
echo "Supabase bundle and rollback rehearsed. Checking all migration hashes."
npm run pilot:migrate
manifest lc_pilot_test | grep -v '^commerce\.' >"$lab/retail.rows"
diff -u "$lab/before.rows" "$lab/retail.rows"
echo "Installing the pilot preserved the retail data and sequence values."
npm run test:pilot
snapshot after
cp -R "$lab/media" "$lab/media-restored"
restore before lc_before_test
restore after lc_pilot_restored_test
diff -r "$lab/media" "$lab/media-restored"
psql -XAtq -v ON_ERROR_STOP=1 -d lc_pilot_restored_test -c 'select id from commerce.media_assets' >"$lab/keys"
test -s "$lab/keys"
while read -r id; do
  for variant in full thumb; do
    test -s "$lab"/media-restored/*/"$id/$variant.webp"
  done
done <"$lab/keys"
# Reuse the restored pre-commerce snapshot after verifying rollback.
test "$(psql -XAtq -d lc_before_test -c "select to_regnamespace('commerce') is null")" = "t"
sed -n '/^create schema commerce;/,/^-- pilot\/010_listing.sql$/p' "$lab/install.sql" |
  awk '/^-- api\/db\/migrations\/0013_cart_reminders.sql$/ {skip=1; next}
       /^-- pilot\/001_shelf.sql$/ {skip=0}
       !skip' >"$lab/009.sql"
psql -Xq -1 -v ON_ERROR_STOP=1 -d lc_before_test -f "$lab/009.sql"
node scripts/listing-upgrade.mjs >"$lab/upgrade.sql"
psql -Xq -v ON_ERROR_STOP=1 -d lc_before_test -f "$lab/upgrade.sql"
test "$(psql -XAtq -d lc_before_test -c "set role lc_pilot_api; select count(*) from commerce.listing_sources")" = "1"
node scripts/listing-upgrade.mjs --order-mail >"$lab/mail.sql"
psql -Xq -v ON_ERROR_STOP=1 -d lc_before_test -f "$lab/mail.sql"
test "$(psql -XAtq -d lc_before_test -c 'set role lc_pilot_api; select count(*) from commerce.order_mail')" = "0"
node scripts/cart-upgrade.mjs >"$lab/cart.sql"
psql -Xq -v ON_ERROR_STOP=1 -d lc_before_test -f "$lab/cart.sql"
test "$(psql -XAtq -d lc_before_test -c 'set role lc_pilot_api; select count(*) from commerce.cart_reminders')" = "0"
echo "Existing installation upgraded through cart reminders."
test "$(psql -XAtq -d lc_pilot_restored_test -c 'select count(*) from commerce.reconciliation where (on_hand,reserved,allocated)<>(physical,held,picked)')" = "0"
LC_PILOT_DATABASE_URL="$db/lc_pilot_restored_test" npm run pilot:migrate
echo "Pre-pilot rollback and post-pilot restore matched all tables, sequence values and media. No balance mismatches."
npm test
npm run test:integration
