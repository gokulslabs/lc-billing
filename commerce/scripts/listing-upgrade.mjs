// Emit one checked upgrade for an existing installation. This script never connects to a database.
import { migrationFiles } from '../dist-api/billing/database.js'

const mail = process.argv.includes('--order-mail')
const target = mail ? 'pilot/011_order_mail.sql' : 'pilot/010_listing.sql'
const files = []
for await (const file of migrationFiles()) {
  if (!/^[a-z0-9_/]+\.sql$/.test(file.key)) throw Error('Unexpected migration name')
  if (file.key === 'api/db/migrations/0013_cart_reminders.sql') continue
  files.push(file)
  if (file.key === target) break
}
const next = files.pop()
if (next?.key !== target) throw Error('Requested migration missing')
const previous = files.map(({key,sha}) => "('" + key + "','" + sha + "')").join(',\n')
process.stdout.write(`begin;
set local search_path = commerce;
set local lock_timeout = '2s';
set local statement_timeout = '60s';
do $check$
begin
  if not pg_try_advisory_xact_lock(727230031)
    or (select count(*) from commerce.migrations) <> ${files.length}
    or exists(values ${previous} except select file,sha256 from commerce.migrations)
  then raise exception 'Expected the unchanged commerce installation through ${mail ? '010' : '009'}'; end if;
end $check$;
${next.sql}
${mail ? '' : 'revoke all on listing_sources,listing_labels from public,anon,authenticated,service_role;'}
insert into migrations(file,sha256) values ('${next.key}','${next.sha}');
commit;
`)
