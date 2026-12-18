#!/usr/bin/env bash
# Separate disposable databases for existing Billing and storefront browser tests.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/postgresql@16/bin:$PATH"
umask 077
lab=$(mktemp -d /tmp/lc-shelf.XXXXXXXX)
cleanup() {
  if [[ -f "$lab/db/postmaster.pid" ]]; then
    pg_ctl -D "$lab/db" -m fast -w stop >/dev/null || return 1
  fi
  rm -r "$lab"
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
createdb lc_test
createdb lc_browser_test
export BROWSER_DATABASE_URL="$db/lc_browser_test"
for f in http.ts catalog/bulk-contracts.ts {catalog,finance,operations,orders,fulfillment}/contracts.ts; do
  cmp "api/$f" "../storefront/api/$f"
done
npm run build
(cd .. && LC_TEST_DATABASE_URL="$db/lc_test" npm test)
(cd ../storefront && npm run build && npm test && npm run test:browser)
