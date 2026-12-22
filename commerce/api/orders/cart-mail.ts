import type { Pool } from 'pg'

type Send = (email: string, subject: string, text: string, messageId: string) => Promise<void>
type Reminder = { cart_id: string; email: string; attempts: number }

export async function deliverCartReminder(pool: Pool, origin: string, send: Send) {
  const { rows: [reminder] } = await pool.query<Reminder>(`
    with candidate as (
      select r.cart_id from cart_reminders r
      where r.sent_at is null and r.due_at <= now() and r.attempts < 8
        and r.due_at > now() - interval '24 hours'
        and exists (select 1 from shop_cart_lines l where l.cart_id = r.cart_id)
        and not exists (select 1 from checkout_quotes q join customer_orders o on o.quote_id = q.id
          where q.cart_id = r.cart_id and o.created_at >= r.created_at)
      order by r.due_at limit 1 for update skip locked
    ), claimed as (
      update cart_reminders r set attempts = attempts + 1, due_at = now() + interval '3 minutes'
      from candidate where candidate.cart_id = r.cart_id returning r.cart_id, r.email, r.attempts
    ) select * from claimed
  `)
  if (!reminder) return false
  try {
    await send(reminder.email, 'Your Ladies Collections bag is waiting',
      'You left pieces in your bag. Return on the same device to review current availability and prices before ordering.\n\n' +
      origin + '/checkout\n\nThis is the one reminder you requested at checkout. For help, reply to this email.\n\nLadies Collections',
      '<cart-' + reminder.cart_id + '@ladiescollection.in>')
  } catch {
    await pool.query(`update cart_reminders set due_at = now() + $3 * interval '1 minute'
      where cart_id = $1 and attempts = $2 and sent_at is null`,
      [reminder.cart_id, reminder.attempts, 2 ** reminder.attempts])
    console.warn('Cart reminder delivery failed', { cartId: reminder.cart_id, attempt: reminder.attempts })
    return true
  }
  await pool.query('update cart_reminders set sent_at = now() where cart_id = $1 and attempts = $2 and sent_at is null',
    [reminder.cart_id, reminder.attempts])
  return true
}

export function startCartMail(pool: Pool, origin: string, send: Send) {
  let stopped = false
  let lastCleanup = 0
  let timer: NodeJS.Timeout
  let running: Promise<void>
  function poll() {
    running = (async () => {
      if (Date.now() - lastCleanup > 60 * 60 * 1000) {
        await pool.query(`delete from cart_reminders where
          (sent_at is null and due_at < now() - interval '24 hours') or
          sent_at < now() - interval '30 days'`)
        lastCleanup = Date.now()
      }
      return deliverCartReminder(pool, origin, send)
    })().catch(() => {
      console.warn('Cart reminder queue unavailable. Check the commerce migration and database connection.')
      return false
    }).then(busy => { if (!stopped) timer = setTimeout(poll, busy ? 250 : 15000) })
  }
  poll()
  return async () => { stopped = true; clearTimeout(timer); await running }
}
