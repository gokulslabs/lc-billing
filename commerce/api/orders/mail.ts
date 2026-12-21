import type { Pool } from 'pg'

const messages = {
  pending_confirmation: 'We received your order. It is awaiting confirmation.',
  confirmed: 'Your order has been confirmed.',
  processing: 'We are preparing your order.',
  cancelled: 'Your order has been cancelled.',
  expired: 'Your order reservation has expired.',
  dispatch: 'A parcel from your order has shipped.',
  deliver: 'A parcel from your order was delivered.',
  fail: 'The courier reported a delivery problem. Please contact the boutique.',
  retry_delivery: 'The courier will try delivery again.',
  start_rto: 'A parcel is on its way back to the boutique.',
  receive_rto: 'The boutique received the parcel back from the courier.',
  request_case: 'We received a request about your order.',
  approve_case: 'Your request was approved.',
  reject_case: 'Your request was declined. Contact the boutique for help.',
  receive_case: 'We received your returned pieces.',
  inspect_case: 'We completed the inspection of your returned pieces.',
  resolve_exchange_credit: 'Your exchange credit has been updated.',
}

type Send = (email: string, subject: string, text: string, messageId: string) => Promise<void>
type Notice = {
  id: string
  attempts: number
  event: keyof typeof messages
  reference: string
  email: string
  guest: boolean
  courier: string | null
  tracking_number: string | null
}

// Claim one committed event without keeping a database transaction open during SMTP.
export async function deliverNext(pool: Pool, origin: string, send: Send) {
  const { rows: [notice] } = await pool.query<Notice>(`
    with candidate as (
      select m.id from commerce.order_mail m
      where m.sent_at is null and m.due_at <= now() and m.attempts < 8
        and m.created_at > now() - interval '24 hours'
        and not exists (
          select 1 from commerce.order_mail earlier
          where earlier.order_id = m.order_id and earlier.id < m.id
            and earlier.sent_at is null and earlier.attempts < 8
            and earlier.created_at > now() - interval '24 hours'
        )
      order by m.due_at,m.id limit 1 for update skip locked
    ), claimed as (
      update commerce.order_mail m set attempts = attempts + 1, due_at = now() + interval '3 minutes'
      from candidate where candidate.id = m.id returning m.*
    )
    select c.id, c.attempts, c.event, o.reference, o.snapshot->>'email' as email,
      o.customer_id is null as guest, s.courier, s.tracking_number
    from claimed c join commerce.customer_orders o on o.id = c.order_id
    left join commerce.order_shipments s on s.id = c.shipment_id and s.order_id = c.order_id
  `)
  if (!notice) return false
  const link = notice.guest ? '/orders/guest' : '/account/orders/' + notice.reference
  const lines = [messages[notice.event], 'Order reference ' + notice.reference]
  if (notice.event === 'dispatch' && notice.tracking_number) {
    lines.push('Track with ' + notice.courier + ' using ' + notice.tracking_number)
  }
  if (notice.guest) lines.push('Use the private code saved at checkout to view your order.')
  lines.push(origin + link, 'For help, reply to this email.', 'Ladies Collections')
  try {
    await send(notice.email, 'Ladies Collections order ' + notice.reference,
      lines.join('\n\n'), '<order-' + notice.reference + '-' + notice.id + '@ladiescollection.in>')
  } catch {
    await pool.query(`update commerce.order_mail set due_at = now() + $3 * interval '1 minute'
      where id = $1 and attempts = $2 and sent_at is null`, [notice.id, notice.attempts, 2 ** notice.attempts])
    console.warn('Order notification delivery failed', { id: notice.id, attempt: notice.attempts })
    return true
  }
  await pool.query('update commerce.order_mail set sent_at = now() where id = $1 and attempts = $2',
    [notice.id, notice.attempts])
  return true
}

export function startOrderMail(pool: Pool, origin: string, send: Send) {
  let stopped = false
  let timer: NodeJS.Timeout
  let running: Promise<void>
  function poll() {
    running = deliverNext(pool, origin, send).catch(() => {
      console.warn('Order mail queue unavailable. Check the commerce migration and database connection.')
      return false
    }).then(busy => {
      if (!stopped) timer = setTimeout(poll, busy ? 250 : 15000)
    })
  }
  poll()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await running
  }
}
