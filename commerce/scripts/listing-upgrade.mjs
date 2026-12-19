// Emit SQL for an existing 009 installation only. This script never connects to a database.
import { migrationFiles } from '../dist-api/billing/database.js'

const files = []
for await (const file of migrationFiles()) {
  if (!/^[a-z0-9_/]+\.sql$/.test(file.key)) throw Error('Unexpected migration name')
  files.push(file)
  if (file.key === 'pilot/010_listing.sql') break
}
const next = files.pop()
if (next?.key !== 'pilot/010_listing.sql') throw Error('Listing migration missing')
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
  then raise exception 'Expected the unchanged commerce installation through 009'; end if;
end $check$;
${next.sql}
revoke all on listing_sources,listing_labels from public,anon,authenticated,service_role;
insert into migrations(file,sha256) values ('${next.key}','${next.sha}');
commit;
`)
