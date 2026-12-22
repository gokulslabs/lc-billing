// Generate a checked, additive upgrade for installations already on order mail (011).
// Run the SQL as the Billing database owner before deploying the API.
import { migrationFiles } from '../dist-api/billing/database.js'

const added = new Set(['api/db/migrations/0013_cart_reminders.sql', 'pilot/012_cart_reminders.sql'])
const previous = []
const next = []
for await (const file of migrationFiles()) {
  if (!/^[a-z0-9_/]+\.sql$/.test(file.key)) throw Error('Unexpected migration name')
  ;(added.has(file.key) ? next : previous).push(file)
}
if (next.length !== 2 || previous.at(-1)?.key !== 'pilot/011_order_mail.sql') throw Error('Unexpected commerce migration chain')
const expected = previous.map(({ key, sha }) => "('" + key + "','" + sha + "')").join(',\n')
process.stdout.write(`begin;
set local search_path = commerce;
set local lock_timeout = '2s';
set local statement_timeout = '60s';
do $check$
begin
  if not pg_try_advisory_xact_lock(727230031)
    or (select count(*) from commerce.migrations) <> ${previous.length}
    or exists(values ${expected} except select file,sha256 from commerce.migrations)
  then raise exception 'Expected the unchanged commerce installation through 011'; end if;
end $check$;
${next.map(({ key, sha, sql }) => `${sql}\ninsert into commerce.migrations(file,sha256) values ('${key}','${sha}');`).join('\n')}
commit;
`)
