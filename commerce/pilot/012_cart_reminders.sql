revoke all on commerce.cart_reminders from public, anon, authenticated, service_role;
grant select, insert, delete, update (email, due_at, attempts, sent_at) on commerce.cart_reminders to lc_pilot_api;
