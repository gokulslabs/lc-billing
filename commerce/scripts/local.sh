#!/usr/bin/env bash
# One throwaway Billing + Commerce database. Only synthetic credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/postgresql@16/bin:$PATH"
[[ -z "${RAILWAY_ENVIRONMENT_NAME:-}" ]] || exit 1
rest=$(bash scripts/postgrest.sh)
export SUPABASE_URL=http://127.0.0.1:54341 SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_demo SUPABASE_PROJECT_ID=local-demo
export VITE_SUPABASE_URL="$SUPABASE_URL" VITE_SUPABASE_PUBLISHABLE_KEY="$SUPABASE_PUBLISHABLE_KEY" VITE_SUPABASE_PROJECT_ID="$SUPABASE_PROJECT_ID"
export LC_COMMERCE_ORIGIN=http://127.0.0.1:3001
export VITE_STOREFRONT_ORIGIN="$LC_COMMERCE_ORIGIN"
if [[ "${1:-}" != --skip-build ]]; then
  npm run build
  (cd ../storefront && npm run build && npm run build:desk)
  (cd .. && SUPABASE_SERVICE_ROLE_KEY=sb_secret_unused npm run build)
fi
# Refuse to reuse a build pointing at a hosted Supabase project.
grep -rl 'http://127.0.0.1:54341' ../.output/public >/dev/null || { echo "Rebuild the local Billing client first.";exit 1; }
umask 077
lab=$(mktemp -d /tmp/lc-demo.XXXXXXXX)
pids=()
cleanup() {
  for pid in "${pids[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  if [[ -f "$lab/db/postmaster.pid" ]]; then pg_ctl -D "$lab/db" -m fast -w stop >/dev/null || return 1; fi
  [[ "$lab" == /tmp/lc-demo.* ]] && rm -r "$lab"
}
trap cleanup EXIT
trap 'exit 0' TERM INT
unset PGHOSTADDR PGSERVICE PGOPTIONS PGDATABASE PGUSER PGPORT PGPASSWORD PGHOST
export PGHOST=127.0.0.1 PGUSER=pilot_owner PGDATABASE=postgres
secret(){ openssl rand -hex 32; }
PGPORT=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
PGPASSWORD=$(secret)
export PGPORT PGPASSWORD
printf '%s\n' "$PGPASSWORD" >"$lab/pw"
initdb -D "$lab/db" --username="$PGUSER" --pwfile="$lab/pw" --auth=scram-sha-256 --no-locale --encoding=UTF8 >"$lab/init.log"
pg_ctl -D "$lab/db" -l "$lab/pg.log" -o "-k $lab -p $PGPORT -h 127.0.0.1" -w start
export LC_PILOT_DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@127.0.0.1:$PGPORT/lc_pilot_test"
createdb lc_pilot_test
psql -X -v ON_ERROR_STOP=1 -c 'create role service_role nologin bypassrls'
npm run pilot:bootstrap
psql -Xq -v ON_ERROR_STOP=1 -d lc_pilot_test -f scripts/seed.sql >"$lab/seed.log"
npm run pilot:migrate
psql -Xq -v ON_ERROR_STOP=1 -d lc_pilot_test -f scripts/demo.sql >>"$lab/seed.log"
export PGRST_JWT_SECRET="$(secret)" SUPABASE_SERVICE_ROLE_KEY="sb_secret_$(secret)" LC_DEMO_PASSWORD="Cotton-Mango!27"
export PGRST_DB_URI="$LC_PILOT_DATABASE_URL" PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=54342 PGRST_DB_SCHEMAS=public
"$rest" & pids+=($!)
node scripts/demo-auth.mjs & pids+=($!)
export LC_PILOT_AUTH_ORIGIN="$SUPABASE_URL" LC_PILOT_AUTH_KEY="$SUPABASE_PUBLISHABLE_KEY"
export PUBLIC_ORIGIN="$LC_COMMERCE_ORIGIN" MEDIA_DIR="$lab/media" SERVE_STOREFRONT=1 LC_GUEST_ORDER_SECRET="$(secret)"
export LC_CHECKOUT_POLICY='{"deliveryPaise":25000,"freeDeliveryAtPaise":3000000,"merchandiseTaxBps":500,"deliveryTaxBps":1800,"reservationSeconds":1800,"quoteSeconds":300}'
export LC_FINANCE_POLICY='{"codEnabled":true,"recordingMethods":["cash","bank_transfer"],"invoice":{"name":"Synthetic boutique","address":["Test lane","Mumbai, India"]}}'
export LC_FULFILLMENT_POLICY='{"regions":[{"name":"Mumbai","prefixes":["400"],"deliveryPaise":25000,"cod":true}],"excludedPins":[],"returnDays":14,"exchangeDays":10}'
mkdir -p "$MEDIA_DIR"
(cd ../storefront && PORT=3001 LOG_LEVEL=warn exec node ../commerce/dist-api/server.js) & pids+=($!)
(cd .. && HOST=127.0.0.1 PORT=3100 exec node .output/server/index.mjs) & pids+=($!)
for n in {1..45}; do
  for pid in "${pids[@]}"; do kill -0 "$pid" || exit 1; done
  if curl -fsS "$PUBLIC_ORIGIN/api/v1/ready" >/dev/null 2>&1 && curl -fsS http://127.0.0.1:3100/admin-login >/dev/null 2>&1; then
    echo 'Ready · http://127.0.0.1:3100/admin-login · admin@example.test · Cotton-Mango!27'
    echo 'Shop · http://127.0.0.1:3001 · Stop with Ctrl+C to discard synthetic records and media'
    if [[ "${LC_DEMO_TEST:-}" == 1 ]]; then
      node scripts/workflow.mjs
      (cd ../storefront && node_modules/.bin/playwright test -c playwright.billing.ts)
      exit
    fi
    wait
    exit
  fi
  sleep 1
done
exit 1
