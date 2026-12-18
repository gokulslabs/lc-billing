-- Synthetic rehearsal only. Include IDs and monetary snapshots, not just row counts.
select format(
  'select %L, count(*), md5(coalesce(string_agg(row_hash, %L order by row_hash),%L)) from (select md5(to_jsonb(t)::text) row_hash from %I.%I t) q',
  schemaname || '.' || tablename, '', '', schemaname, tablename)
from pg_tables where schemaname in ('public','commerce','auth') order by schemaname,tablename
\gexec
select format('select %L,last_value,is_called from %I.%I',n.nspname||'.'||c.relname,n.nspname,c.relname)
from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='S' and n.nspname in ('public','commerce','auth') order by n.nspname,c.relname
\gexec
