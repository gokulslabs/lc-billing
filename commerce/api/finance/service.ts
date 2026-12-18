import { isPilot } from '../db/index.js'
import { and, desc, eq, sql } from 'drizzle-orm'
import { staffUsers } from '../auth/schema.js'
import type { Config } from '../config.js'
import type { Transaction } from '../customer/routes.js'
import type { Database } from '../db/index.js'
import { HttpError } from '../http.js'
import { orders } from '../orders/schema.js'
import type { EntryInput, FinanceReport, StaffFinance } from './contracts.js'
import { invoices, paymentEntries, type InvoiceSeller } from './schema.js'

type Executor = Pick<Database, 'select' | 'execute'>
type Order = typeof orders.$inferSelect
type Entry = typeof paymentEntries.$inferSelect
export const invoiceNumber = (number: number, prefix = 'LC-STG') => `${prefix}-${String(number).padStart(8, '0')}`
export const paymentEligible = (order: Pick<Order, 'status'>) => order.status === 'confirmed' || order.status === 'processing'
export const orderMissing = () => new HttpError(404, 'ORDER_NOT_FOUND', 'Order was not found')

function exact(value: string | number | null) {
  const amount = Number(value)
  if (!Number.isSafeInteger(amount)) throw new Error('Financial total outside supported integer range')
  return amount
}

type OrderAmounts = { collected: number; refunded: number; invoice: string | null; invoiceSample: boolean | null; credit: number }

export async function financeForOrders(db: Executor, ids: string[]) {
  if (!ids.length) return new Map<string, OrderAmounts>()
  const { rows } = await db.execute<{ id: string; collected: string | null; refunded: string | null; invoice: string | null; sample: boolean | null; credit: string | null }>(sql`
    select o.id, sum(l.collected_paise) as collected, sum(l.refunded_paise) as refunded, case when i.number is not null then i.prefix||'-'||lpad(i.number::text,greatest(8,length(i.number::text)),'0') end as invoice, i.sample, c.credit_paise as credit
    from customer_orders o left join payment_ledger l on l.order_id = o.id
    left join order_invoices i on i.order_id = o.id left join fulfillment_credits c on c.order_id = o.id
    where o.id in (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})
    group by o.id, i.number, i.prefix, i.sample, c.credit_paise`)
  return new Map(rows.map(row => [row.id, { collected: exact(row.collected), refunded: exact(row.refunded), invoice: row.invoice, invoiceSample: row.sample, credit: exact(row.credit) }]))
}

export function paymentSummary(order: Order, amounts: OrderAmounts = { collected: 0, refunded: 0, invoice: null, invoiceSample: null, credit: 0 }) {
  const netPaise = amounts.collected - amounts.refunded
  const closed = order.status === 'cancelled' || order.status === 'expired'
  const total = closed ? 0 : order.snapshot.totals.totalPaise - amounts.credit
  const settlementThreshold = closed ? order.snapshot.totals.totalPaise : total
  return {
    paymentMethod: order.snapshot.paymentMethod ?? 'manual',
    paymentState: netPaise > 0 && netPaise >= settlementThreshold ? 'paid' as const
      : amounts.refunded > 0 ? (netPaise === 0 ? 'refunded' as const : 'partially_refunded' as const)
        : netPaise === 0 ? 'unpaid' as const : 'partially_paid' as const,
    invoiceNumber: amounts.invoice,
    invoiceSample: amounts.invoiceSample,
    creditPaise: amounts.credit,
    finance: { collectedPaise: amounts.collected, refundedPaise: amounts.refunded, netPaise,
      outstandingPaise: Math.max(0, total - netPaise), refundDuePaise: Math.max(0, netPaise - total) },
  }
}

async function verifyActor(db: Database, tx: Transaction, staffId: string) {
  if (isPilot(db)) {
    const { rows: [row] } = await tx.execute(sql`select lock_finance_admin(${staffId}) as allowed`)
    if (!row?.allowed) throw new HttpError(403, 'FORBIDDEN', 'Financial records require Billing administrator access')
    return
  }
  const [staff] = await tx.select({ id: staffUsers.id }).from(staffUsers)
    .where(and(eq(staffUsers.id, staffId), eq(staffUsers.role, 'admin'), eq(staffUsers.active, true))).for('share')
  if (!staff) throw new HttpError(403, 'FORBIDDEN', 'Financial records require administrator access')
}

export async function lockFinanceOrder(tx: Transaction, reference: string) {
  const [order] = await tx.select().from(orders).where(eq(orders.reference, reference)).for('update')
  if (!order) throw orderMissing()
  return order
}

export async function staffLedger(db: Database, reference: string, policy: Config['LC_FINANCE_POLICY']): Promise<StaffFinance> {
  const staffName = isPilot(db)
    ? sql<string>`coalesce((select full_name from ledger_staff where id=${paymentEntries.staffId}),${staffUsers.email})`
    : staffUsers.email
  const entries = await db.select({ entry: paymentEntries, staffEmail: staffName, seller: sql<InvoiceSeller | null | undefined>`case when ${orders.snapshot} ? 'invoiceSeller' then ${orders.snapshot}->'invoiceSeller' end`,
    sellerFrozen: sql<boolean>`${orders.snapshot} ? 'invoiceSeller'`, methods: sql<StaffFinance['methods'] | null>`${orders.snapshot}->'recordingMethods'` }).from(orders)
    .leftJoin(paymentEntries, eq(paymentEntries.orderId, orders.id)).leftJoin(staffUsers, eq(staffUsers.id, paymentEntries.staffId))
    .where(eq(orders.reference, reference)).orderBy(desc(paymentEntries.recordedAt), desc(paymentEntries.id))
  if (!entries.length) throw orderMissing()
  return {
    methods: entries[0].methods ?? policy?.recordingMethods ?? [], invoiceEnabled: entries[0].sellerFrozen ? !!entries[0].seller : !!policy?.invoice,
    entries: entries.flatMap(({ entry, staffEmail }) => entry && staffEmail
      ? [{ ...entry, staffEmail, recordedAt: entry.recordedAt.toISOString() }] : []),
  }
}

function matches(entry: Entry, input: EntryInput) {
  return entry.kind === input.kind && entry.reason === input.reason && (input.kind === 'reversal'
    ? entry.reversesId === input.reversesId
    : entry.amountPaise === input.amountPaise && entry.recordReference === input.recordReference && entry.method === input.method)
}

export async function recordEntry(db: Database, reference: string, input: EntryInput, staffId: string, policy: Config['LC_FINANCE_POLICY']) {
  try {
    return await db.transaction(async tx => {
      await verifyActor(db, tx, staffId)
      const order = await lockFinanceOrder(tx, reference)
      const [previous] = await tx.select().from(paymentEntries).where(and(eq(paymentEntries.orderId, order.id),
        eq(paymentEntries.operationId, input.operationId)))
      if (previous) {
        if (!matches(previous, input)) throw new HttpError(409, 'PAYMENT_REPLAY_CONFLICT', 'This operation was already recorded with different details')
        return { id: previous.id, replay: true }
      }
      const methods = order.snapshot.recordingMethods ?? policy?.recordingMethods
      if (!methods?.length) throw new HttpError(503, 'FINANCE_CLOSED', 'Manual financial recording is unavailable')
      let values
      if (input.kind === 'reversal') {
        const [original] = await tx.select().from(paymentEntries)
          .where(and(eq(paymentEntries.orderId, order.id), eq(paymentEntries.id, input.reversesId)))
        if (!original || original.kind === 'reversal') throw new HttpError(409, 'INVALID_REVERSAL', 'Select an original payment or refund from this order')
        const [reversal] = await tx.select({ id: paymentEntries.id }).from(paymentEntries).where(eq(paymentEntries.reversesId, original.id))
        if (reversal) throw new HttpError(409, 'ALREADY_REVERSED', 'This record was already reversed')
        values = { reversesId: original.id, amountPaise: original.amountPaise }
      } else {
        if (!methods.includes(input.method)) throw new HttpError(400, 'METHOD_DISABLED', 'This manual recording method is unavailable')
        const { amountPaise, method, recordReference } = input
        values = { amountPaise, method, recordReference }
      }
      const [record] = await tx.insert(paymentEntries).values({
        ...values, orderId: order.id, staffId, kind: input.kind, operationId: input.operationId, reason: input.reason,
      }).returning({ id: paymentEntries.id })
      return { id: record.id, replay: false }
    })
  } catch (error) {
    // Drizzle wraps PostgreSQL errors. Only expected business constraints are mapped.
    const cause = (error as { cause?: { code?: string; constraint?: string } }).cause
    if (cause?.constraint === 'payment_order_status') throw new HttpError(409, 'PAYMENT_ORDER_STATUS', 'Confirm this order before recording money. Closed orders only accept refunds and corrections.')
    if (cause?.constraint === 'payment_order_total') throw new HttpError(409, 'OVERPAYMENT', 'This record would exceed the order total')
    if (cause?.constraint === 'payment_refund_coverage') throw new HttpError(409, 'INSUFFICIENT_FUNDS', 'This record would leave more refunds than collections on the order')
    if (cause?.constraint === 'payment_amount_range') throw new HttpError(409, 'AMOUNT_RANGE', 'The financial total exceeds the supported range')
    if (cause?.constraint === 'payment_entries_kind_method_record_reference_unique') {
      throw new HttpError(409, 'DUPLICATE_RECORD_REFERENCE', 'This manual reference was already recorded for this method and record type')
    }
    throw error
  }
}

export async function issueInvoice(db: Database, reference: string, seller: InvoiceSeller | null | undefined, staffId: string, identity: { prefix: string; sample: boolean }) {
  return db.transaction(async tx => {
    await verifyActor(db, tx, staffId)
    const order = await lockFinanceOrder(tx, reference)
    const [old] = await tx.select().from(invoices).where(eq(invoices.orderId, order.id))
    if (old) return { invoiceNumber: invoiceNumber(old.number, old.prefix), replay: true }
    const issuer = order.snapshot.invoiceSeller === undefined ? seller : order.snapshot.invoiceSeller
    if (!issuer) throw new HttpError(503, 'INVOICE_CLOSED', 'Invoice issuance is unavailable')
    if (!paymentEligible(order)) throw new HttpError(409, 'INVOICE_ORDER_STATUS', 'Invoices can only be issued for confirmed or processing orders')
    const [invoice] = await tx.insert(invoices).values({ orderId: order.id, staffId, seller: issuer, ...identity }).returning()
    return { invoiceNumber: invoiceNumber(invoice.number, invoice.prefix), replay: false }
  })
}

export async function financeReport(db: Database, start: string, end: string): Promise<FinanceReport> {
  if (start.startsWith('0000') || end.startsWith('0000') || start > end || Date.parse(end) - Date.parse(start) > 365 * 86400000) {
    throw new HttpError(400, 'INVALID_REPORT_RANGE', 'Choose a start and end date within one year')
  }
  const { rows: [row] } = await db.execute<Record<string, string>>(sql`
    with bounds as (
      select ${start}::date::timestamp at time zone 'Asia/Kolkata' as starts,
        (${end}::date + 1)::timestamp at time zone 'Asia/Kolkata' as ends
    ), flows as (
      select coalesce(sum(collected_paise), 0) as collections, coalesce(sum(refunded_paise), 0) as refunds
      from payment_ledger, bounds where recorded_at >= starts and recorded_at < ends
    ), balances as (
      select order_id, sum(collected_paise - refunded_paise) as net from payment_ledger group by order_id
    ), order_totals as (
      select status, created_at, case when status in ('cancelled','expired') then 0 else (snapshot->'totals'->>'totalPaise')::bigint - coalesce(credit_paise, 0) end as total, coalesce(net, 0) as net
      from customer_orders left join balances on balances.order_id = customer_orders.id
      left join fulfillment_credits on fulfillment_credits.order_id = customer_orders.id
    ), metrics as (
      select count(*) filter (where status in ('confirmed','processing') and created_at >= starts and created_at < ends) as sales_count,
        coalesce(sum(total) filter (where status in ('confirmed','processing') and created_at >= starts and created_at < ends), 0) as sales,
        coalesce(sum(greatest(total - net, 0)) filter (where status in ('confirmed','processing')), 0) as outstanding,
        coalesce(sum(greatest(net - total, 0)), 0) as refund_due
      from order_totals, bounds
    ) select * from metrics, flows`)
  return { start, end, salesCount: exact(row.sales_count), salesPaise: exact(row.sales),
    collectionsPaise: exact(row.collections), refundsPaise: exact(row.refunds),
    outstandingPaise: exact(row.outstanding), refundDuePaise: exact(row.refund_due) }
}
