import { deliverNext } from '../orders/mail.js'
import { randomUUID, randomInt } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'
import sharp from 'sharp'
import { beforeAll, afterAll, expect, it } from 'vitest'
import { createApp } from '../app.js'
import { localAuth } from '../billing/session.js'
import { installPilot, pilotUrl } from '../billing/database.js'
import { loadConfig } from '../config.js'
import { connect } from '../db/index.js'
import { expireOrders } from '../orders/service.js'
import type { AdminProduct } from '../catalog/contracts.js'

const url = pilotUrl()
const retail = new Pool({ connectionString: url })
const tills = new Pool({ connectionString: url, options: '-c role=service_role' })
const { db, pool } = connect(url, true)
const media = await mkdtemp(join(process.env.LC_TEST_MEDIA_PARENT ?? tmpdir(), 'lc-shelf-'))
const origin = 'http://127.0.0.1:3001'
const users = { manager: randomUUID(), packer: randomUUID(), master: randomUUID(), customer: randomUUID() }
const auth = async (token: string) => (Object.hasOwn(users, token) ? users[token as keyof typeof users] : null)
const config = (seconds = 600) =>
  loadConfig({
    DATABASE_URL: url,
    PUBLIC_ORIGIN: origin,
    LOG_LEVEL: 'silent',
    MEDIA_DIR: media,
    LC_GUEST_ORDER_SECRET: '4'.repeat(64),
    LC_CHECKOUT_POLICY: JSON.stringify({
      deliveryPaise: 25000,
      freeDeliveryAtPaise: 3000000,
      merchandiseTaxBps: 500,
      deliveryTaxBps: 1800,
      reservationSeconds: seconds,
      quoteSeconds: 180,
    }),
    LC_FINANCE_POLICY: JSON.stringify({
      codEnabled: true,
      recordingMethods: ['cash', 'bank_transfer'],
      invoice: { name: 'Synthetic test', address: ['Test lane', 'Mumbai, India'] },
    }),
    LC_FULFILLMENT_POLICY: JSON.stringify({
      regions: [{ name: 'Mumbai', prefixes: ['400'], deliveryPaise: 25000, cod: true }],
      excludedPins: [],
      returnDays: 14,
      exchangeDays: 10,
    }),
  })
const app = await createApp(db, config(), undefined, auth)
const short = await createApp(db, config(1), undefined, auth)
const key = randomUUID().slice(0, 8)
let group: string
let image: string
let sequence = randomInt(8000000, 9790000)
let remote = 1
const label = () => 'IN' + ++sequence
function send(
  path: string,
  method: 'GET' | 'PUT' | 'POST' = 'GET',
  credential = '',
  payload?: object,
  target = app,
) {
  return target.inject({
    url: '/api/v1' + path,
    method,
    remoteAddress: '127.0.0.' + ((++remote % 250) + 1),
    headers: {
      origin,
      ...(credential.includes('=')
        ? { cookie: credential }
        : credential
          ? { authorization: 'Bearer ' + credential }
          : {}),
    },
    ...(payload ? { payload } : {}),
  })
}
const receipt = (id: string, barcode: string, quantity = 1, operation: string = randomUUID()) =>
  retail.query("select * from public.shop_receive_stock_once($1,$2,$3,$4,1,$5,65.75,'Test supplier','TEST')", [
    operation,
    users.manager,
    id,
    barcode,
    quantity,
  ])
async function product(unit = 'NO') {
  const code = 'QA-' + randomUUID().slice(0, 8).toUpperCase()
  const {
    rows: [row],
  } = await retail.query(
    "insert into public.products(group_id,name,unit,price,code) values($1,'Test kurta',$2,100,$3) returning id,code",
    [group, unit, code],
  )
  return row as { id: string; code: string }
}
const draft = (id: string, labels: string[]) => ({
  billingId: id,
  slug: 'kurta-' + id,
  category: key,
  collection: key,
  variants: [{ code: 'SKU-' + id.toUpperCase(), color: 'Rose', size: 'M', hex: '#aabbcc', labels }],
})
const enroll = (id: string, labels: string[]) =>
  send('/staff/billing/listings', 'POST', 'manager', draft(id, labels))
async function update(saved: AdminProduct, status: string) {
  const { id: _id, ...input } = saved
  const response = await send('/staff/catalog/products/' + saved.slug, 'PUT', 'manager', {
    ...input,
    status,
    description: 'Handwoven kurta',
    fabric: 'Silk',
    care: 'Dry clean',
    dispatch: '3 days',
    sizeGuide: 'True to size',
    gallery: [{ image, alt: 'Test piece', color: null }],
  })
  expect(response.statusCode, response.body).toBe(200)
  return response.json<AdminProduct>()
}
async function shelf(count = 1) {
  const { id, code } = await product()
  const labels = Array.from({ length: count }, label)
  for (const barcode of labels) await receipt(id, barcode)
  const created = await enroll(id, labels)
  expect(created.statusCode, created.body).toBe(201)
  const saved = created.json<AdminProduct>()
  expect((await send('/products/' + saved.slug)).statusCode).toBe(404)
  const published = await update(saved, 'published')
  return { id, code, labels, barcode: labels[0], skuId: saved.skus[0].id!, published }
}
type Shelf = Awaited<ReturnType<typeof shelf>>
async function prepare(item: Shelf, quantity = 1, target = app) {
  const guest = await send('/shop/cart', 'GET', '', undefined, target)
  const cookie = String(guest.headers['set-cookie']).split(';')[0]
  const line = await send('/shop/cart/lines', 'POST', cookie, { skuId: item.skuId, quantity }, target)
  expect(line.statusCode, line.body).toBe(200)
  const offer = await send(
    '/checkout/quotes',
    'POST',
    cookie,
    {
      paymentMethod: 'cod',
      email: 'guest@example.test',
      destination: {
        address: {
          recipientName: 'Test shopper',
          phone: '9876543210',
          addressLine1: '12 Sample Lane',
          addressLine2: '',
          city: 'Mumbai',
          state: 'Maharashtra',
          pinCode: '400001',
        },
      },
    },
    target,
  )
  expect(offer.statusCode, offer.body).toBe(201)
  const quoteId = offer.json().id
  return { cookie, quoteId, place: () => send('/checkout/orders', 'POST', cookie, { quoteId }, target) }
}
function cashier(item: Shelf, op: string = randomUUID(), client: Pick<Pool, 'query'> = tills) {
  const body = JSON.stringify({
    customer: { kind: 'walk-in' },
    lines: [{ inventoryNo: item.barcode, productId: item.id, quantity: 1, rate: 100 }],
    discount: 0,
    total: 100,
    paymentMode: 'UPI',
    received: 100,
  })
  return client.query('select public.shop_checkout_invoice($1,$2,$3,current_date,$2::text::jsonb) as id', [
    op,
    body,
    users.manager,
  ])
}
async function balance(item: Shelf) {
  const {
    rows: [row],
  } = await retail.query(
    'select on_hand,reserved,allocated,physical,held,picked from commerce.reconciliation where sku_id=$1',
    [item.skuId],
  )
  expect([row.on_hand, row.reserved, row.allocated]).toEqual([row.physical, row.held, row.picked])
  return [row.on_hand, row.reserved, row.allocated]
}
const transition = (ref: string, action: string) =>
  send('/staff/orders/' + ref + '/transition', 'POST', 'packer', { action, reason: 'Synthetic QA' })
const fulfillment = (ref: string, body: object, operationId: string = randomUUID()) =>
  send('/staff/orders/' + ref + '/fulfillment', 'POST', 'packer', { operationId, ...body })

beforeAll(async () => {
  await installPilot(retail)
  await installPilot(retail)
  for (const [name, id] of Object.entries(users)) {
    await retail.query(
      'insert into auth.users(id,email,raw_user_meta_data) values($1,$2,\'{"account_type":"customer"}\')',
      [id, id + '@example.test'],
    )
    if (name === 'customer') continue
    await retail.query("insert into employees(id,full_name,email,department) values($1,$2,$3,'ADMIN')", [
      id,
      name,
      id + '@example.test',
    ])
    await retail.query('insert into user_roles(user_id,role) values($1,$2)', [
      id,
      name === 'manager' ? 'admin' : name === 'master' ? 'master' : 'staff',
    ])
    if (name !== 'manager') await retail.query("insert into commerce.operators values($1,'inventory')", [id])
  }
  group = (
    await retail.query('insert into product_groups(code,name) values($1,$2) returning id', [
      key.toUpperCase(),
      'Pilot ' + key,
    ])
  ).rows[0].id
  for (const table of ['categories', 'collections']) {
    await retail.query(
      'insert into commerce.' + table + "(slug,name,description,published) values($1,'QA','Synthetic',true)",
      [key],
    )
  }
  const payload = await sharp({ create: { width: 700, height: 900, channels: 3, background: '#564344' } })
    .png()
    .toBuffer()
  const result = await app.inject({
    url: '/api/v1/staff/media',
    method: 'POST',
    headers: { origin, authorization: 'Bearer manager', 'content-type': 'image/png' },
    payload,
  })
  expect(result.statusCode, result.body).toBe(201)
  image = result.json().image
})
afterAll(async () => {
  await Promise.all([app.close(), short.close()])
  await Promise.all([
    pool.end(),
    tills.end(),
    retail.end(),
    process.env.LC_TEST_MEDIA_PARENT ? undefined : rm(media, { recursive: true, force: true }),
  ])
})

it('queues committed customer updates once and retries in order after a mail outage', async () => {
  const item = await shelf()
  const { place } = await prepare(item)
  const order = (await place()).json()
  await place()
  expect((await transition(order.order.reference, 'confirm')).statusCode).toBe(200)
  const sent: string[] = []
  const deliver = () => deliverNext(pool, origin, async (address, subject, body) => {
    expect(address).toBe('guest@example.test')
    expect(subject).toContain(order.order.reference)
    expect(body).not.toContain(order.guestCode)
    sent.push(body)
  })
  await deliverNext(pool, origin, async () => { throw Error('Offline') })
  expect(await deliver()).toBe(false)
  await retail.query('update commerce.order_mail set due_at = now() where attempts = 1')
  await Promise.all([deliver(), deliver()])
  await deliver()
  expect(await deliver()).toBe(false)
  expect(sent).toHaveLength(2)
  expect(sent[0]).toContain('awaiting confirmation')
  expect(sent[1]).toContain('has been confirmed')
})

it('publishes an existing product, edits just the web price, unpublishes and never creates stock', async () => {
  const item = await shelf()
  const path = '/products/' + item.published.slug
  const matches = await send('/staff/billing/products?q=' + item.code, 'GET', 'manager')
  expect(matches.json().items[0]).toMatchObject({ id: item.id, listing_id: item.published.id })
  const live = await send(path)
  expect(live.json().skus[0]).toMatchObject({ available: true, pricePaise: 10000 })
  expect(live.body).not.toContain(item.barcode)
  expect(live.body).not.toContain('cost')
  item.published.skus[0].pricePaise = 12000
  const edited = await update(item.published, 'published')
  expect((await send(path)).json().skus[0].pricePaise).toBe(12000)
  await update(edited, 'draft')
  expect((await send(path)).statusCode).toBe(404)
  expect((await enroll(item.id, item.labels)).statusCode).toBe(409)
  expect((await retail.query('select price::int from products where id=$1', [item.id])).rows[0].price).toBe(100)
  expect(await balance(item)).toEqual([1, 0, 0])
})

it('prevents POS billing after checkout and replays the same quote after a lost response', async () => {
  const item = await shelf()
  const { place, quoteId, cookie } = await prepare(item)
  const preview = async () => (await tills.query('select public.shop_preview_counted_piece($1) as value',[item.barcode])).rows[0].value
  expect(await preview()).toMatchObject({available:1})
  const results = await Promise.all([place(), place()])
  expect(await preview()).toEqual({onlineReserved:true})
  expect(results.map((r) => r.statusCode).sort(), results.map((r) => r.body).join(' ')).toEqual([200, 201])
  const ref = results[0].json().order.reference
  expect(results[1].json().order.reference).toBe(ref)
  const recovery = await send('/checkout/recovery', 'POST', cookie, { quoteId })
  expect(recovery.body).toContain(ref)
  await expect(cashier(item)).rejects.toMatchObject({ code: 'PT409' })
  expect(await balance(item)).toEqual([1, 1, 0])
  expect((await send('/products/' + item.published.slug)).json().skus[0].available).toBe(false)
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  expect(await balance(item)).toEqual([1, 0, 1])
  await expect(cashier(item)).rejects.toMatchObject({ code: 'PT409' })
  for (let i = 0; i < 2; i++) expect((await transition(ref, 'cancel')).statusCode).toBe(200)
  expect(await balance(item)).toEqual([1, 0, 0])
  const op = randomUUID()
  const invoice = (await cashier(item, op)).rows[0].id
  expect((await cashier(item, op)).rows[0].id).toBe(invoice)
  expect(await balance(item)).toEqual([0, 0, 0])
})

async function waitForBlocked(sqlFragment: string) {
  for (let i = 0; i < 150; i++) {
    const result = await retail.query(
      `select 1 from pg_stat_activity
      where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and query ilike $1`,
      ['%' + sqlFragment + '%'],
    )
    if (result.rowCount) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw Error('Expected a blocked transaction for ' + sqlFragment)
}
async function winners(item: Shelf) {
  const {
    rows: [counts],
  } = await retail.query(
    `
    select (select count(*)::int from public.invoice_lines where inventory_no=$1) as pos,
      (select count(*)::int from commerce.order_stock where sku_id=$2) as web,
      (select count(*)::int from commerce.claims c join commerce.shelf s on s.item_id=c.item_id where s.sku_id=$2) as claims`,
    [item.barcode, item.skuId],
  )
  expect(counts.pos + counts.web).toBe(1)
  expect(counts.claims).toBe(counts.web)
  expect(await balance(item)).toEqual([counts.web, counts.web, 0])
  return counts
}

it('POS holds the last piece uncommitted while checkout starts, then only the invoice commits', async () => {
  const item = await shelf()
  const { place } = await prepare(item)
  const pos = await tills.connect()
  try {
    await pos.query('begin')
    await cashier(item, randomUUID(), pos)
    const online = place().then((r) => r)
    await waitForBlocked('stock_balances')
    await pos.query('commit')
    const lost = await online
    expect(lost.statusCode, lost.body).toBe(409)
    expect((await winners(item)).pos).toBe(1)
  } finally {
    await pos.query('rollback')
    pos.release()
  }
})

it('web holds the actual inventory row before commit, then a waiting POS sale rolls back', async () => {
  const item = await shelf()
  const { place } = await prepare(item)
  const gate = await retail.connect()
  // A test-only barrier *after* the real order_stock trigger. No timing assumption.
  await gate.query(`
    create function commerce.pause_${key}() returns trigger language plpgsql as $$
      begin perform pg_advisory_xact_lock(727230099); return null; end $$;
    create trigger z_pause_${key} after insert on commerce.order_stock
      for each row when (new.sku_id='${item.skuId}') execute function commerce.pause_${key}();
    select pg_advisory_lock(727230099)`)
  try {
    const online = place().then((r) => r)
    await waitForBlocked('order_stock')
    const pos = cashier(item).catch((e) => e)
    await waitForBlocked('shop_checkout_invoice')
    await gate.query('select pg_advisory_unlock(727230099)')
    const web = await online
    expect(web.statusCode, web.body).toBe(201)
    expect(await pos).toMatchObject({ code: 'PT409' })
    expect((await winners(item)).web).toBe(1)
  } finally {
    await gate.query('select pg_advisory_unlock_all()')
    await gate.query('drop function commerce.pause_' + key + '() cascade')
    gate.release()
  }
})

it('runs eight independent concurrent last-piece checkouts without an artificial lock', async () => {
  for (let i = 0; i < 8; i++) {
    const item = await shelf()
    const { place } = await prepare(item)
    const [pos, web] = await Promise.all([
      cashier(item)
        .then(() => 201)
        .catch((error) => (error.code === 'PT409' ? 409 : 500)),
      place(),
    ])
    expect([pos, web.statusCode].sort(), web.body).toEqual([201, 409])
    await winners(item)
  }
})

it('rejects a pending POS lock without leaving a phantom order and permits retry after rollback', async () => {
  const item = await shelf()
  const { place } = await prepare(item)
  const client = await retail.connect()
  try {
    await client.query('begin')
    await client.query('select id from inventory_items where inventory_no=$1 for update', [item.barcode])
    const busy = await place()
    expect(busy.statusCode, busy.body).toBe(409)
    expect(await balance(item)).toEqual([1, 0, 0])
    await client.query('rollback')
    expect((await place()).statusCode).toBe(201)
    await winners(item)
  } finally {
    await client.query('rollback')
    client.release()
  }
})

it('expires a reservation once, keeping the history and releasing the barcode for POS', async () => {
  const item = await shelf()
  const { place } = await prepare(item, 1, short)
  const placed = await place()
  expect(placed.statusCode, placed.body).toBe(201)
  const { reservationExpiresAt, reference } = placed.json().order
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, Date.parse(reservationExpiresAt) - Date.now()) + 70),
  )
  await Promise.all([expireOrders(db), expireOrders(db)])
  expect(await balance(item)).toEqual([1, 0, 0])
  expect((await send('/staff/orders/' + reference, 'GET', 'manager')).json().status).toBe('expired')
  await cashier(item)
  expect(await balance(item)).toEqual([0, 0, 0])
})

async function confirmed(item: Shelf, quantity = 1) {
  const placed = await (await prepare(item, quantity)).place()
  expect(placed.statusCode, placed.body).toBe(201)
  const { order, guestCode } = placed.json()
  const ref = order.reference
  expect((await transition(ref, 'confirm')).statusCode).toBe(200)
  return { ref, guestCode, total: order.totals.totalPaise }
}
async function parcel(ref: string, item: Shelf, quantity = 1, exchangeId?: string) {
  const draft = await fulfillment(ref, {
    action: 'create_shipment',
    courier: 'Test courier',
    trackingNumber: 'QA-' + randomUUID(),
    items: [{ skuId: item.skuId, quantity }],
    exchangeId,
  })
  expect(draft.statusCode, draft.body).toBe(201)
  return draft.json().shipmentId as string
}
const scan = (shipmentId: string, barcode: string) =>
  send('/staff/billing/scan', 'POST', 'packer', { shipmentId, barcode })
const inspect = (caseId: string, barcode: string, disposition = 'sellable') =>
  send('/staff/billing/inspection', 'POST', 'packer', { caseId, barcode, disposition })
async function aftercare(
  ref: string,
  code: string,
  item: Shelf,
  kind: string,
  quantity: number,
  shipmentId?: string,
) {
  const result = await send('/orders/guest/aftercare', 'POST', '', {
    reference: ref,
    code,
    request: {
      operationId: randomUUID(),
      kind,
      items: [{ skuId: item.skuId, quantity }],
      shipmentId,
      reason: 'Synthetic request',
    },
  })
  expect(result.statusCode, result.body).toBe(201)
  const caseId = result.json().caseId as string
  for (const action of kind === 'cancellation' ? ['approve_case'] : ['approve_case', 'receive_case']) {
    const step = await fulfillment(ref, { action, caseId, reason: 'Synthetic approval' })
    expect(step.statusCode, step.body).toBe(201)
  }
  return caseId
}
const disposition = (caseId: string, item: Shelf, sellable: number, damaged: number) => ({
  action: 'inspect_case',
  caseId,
  items: [{ skuId: item.skuId, sellable, damaged, nonSellable: 0 }],
  reason: 'Synthetic inspection',
})
async function dispatch(ref: string, shipmentId: string, labels: string[]) {
  for (const barcode of labels) {
    const scanned = await scan(shipmentId, barcode)
    expect(scanned.statusCode, scanned.body).toBe(200)
  }
  const key = randomUUID()
  const sent = await fulfillment(ref, { action: 'dispatch', shipmentId }, key)
  expect(sent.statusCode, sent.body).toBe(201)
  const replay = await fulfillment(ref, { action: 'dispatch', shipmentId }, key)
  expect(replay.statusCode, replay.body).toBe(200)
  const delivered = await fulfillment(ref, { action: 'deliver', shipmentId })
  expect(delivered.statusCode, delivered.body).toBe(201)
}
it('requires exact scans, preserves acquisition cost and the web ledger, restores only inspected good pieces', async () => {
  const item = await shelf(2)
  const { ref, guestCode, total } = await confirmed(item, 2)
  const finance = '/staff/orders/' + ref + '/finance'
  const payment = {
    kind: 'payment',
    amountPaise: total,
    method: 'cash',
    recordReference: randomUUID().toUpperCase(),
    operationId: randomUUID(),
    reason: 'Synthetic payment',
  }
  expect((await send(finance, 'POST', 'packer', payment)).statusCode).toBe(403)
  const paid = await send(finance, 'POST', 'manager', payment)
  expect(paid.statusCode, paid.body).toBe(201)
  expect((await send(finance, 'POST', 'manager', payment)).statusCode).toBe(200)
  const invoicePath = '/staff/orders/' + ref + '/invoice'
  const issued = await send(invoicePath, 'POST', 'manager')
  expect(issued.statusCode, issued.body).toBe(201)
  expect((await send(invoicePath, 'POST', 'manager')).json().invoiceNumber).toBe(issued.json().invoiceNumber)
  const pdf = await send(invoicePath, 'GET', 'manager')
  expect(pdf.headers['content-type']).toContain('application/pdf')
  expect(pdf.headers['content-disposition']).toContain(issued.json().invoiceNumber)
  const shipmentId = await parcel(ref, item, 2)
  expect((await scan(shipmentId, label())).statusCode).toBe(409)
  for (let i = 0; i < 2; i++) expect((await scan(shipmentId, item.barcode)).statusCode).toBe(200)
  const missing = await fulfillment(ref, { action: 'dispatch', shipmentId })
  expect(missing.statusCode, missing.body).toBe(409)
  expect(await balance(item)).toEqual([2, 0, 2])
  await dispatch(ref, shipmentId, item.labels)
  expect(await balance(item)).toEqual([0, 0, 0])
  const caseId = await aftercare(ref, guestCode, item, 'return', 2, shipmentId)
  const issue = disposition(caseId, item, 1, 1)
  expect((await fulfillment(ref, issue)).statusCode).toBe(409)
  expect((await inspect(caseId, label())).statusCode).toBe(409)
  expect((await inspect(caseId, item.labels[0], 'damaged')).statusCode).toBe(200)
  expect((await inspect(caseId, item.labels[1])).statusCode).toBe(200)
  expect(await balance(item)).toEqual([0, 0, 0])
  const op = randomUUID()
  const result = await fulfillment(ref, issue, op)
  expect(result.statusCode, result.body).toBe(201)
  expect((await fulfillment(ref, issue, op)).statusCode).toBe(200)
  expect(await balance(item)).toEqual([1, 0, 0])
  const { rows } = await retail.query(
    `select i.inventory_no,i.status,i.cost::float8,c.state,c.cost::float8 as sale_cost
    from inventory_items i join commerce.claims c on c.item_id=i.id where i.product_id=$1 order by i.inventory_no`,
    [item.id],
  )
  expect(rows).toEqual([
    { inventory_no: item.labels[0], status: 'sold', cost: 65.75, state: 'damaged', sale_cost: 65.75 },
    { inventory_no: item.labels[1], status: 'available', cost: 65.75, state: 'returned', sale_cost: 65.75 },
  ])
  expect((await retail.query('select 1 from invoice_lines where product_id=$1', [item.id])).rowCount).toBe(0)
  const refund = {
    ...payment,
    kind: 'refund',
    amountPaise: 20000,
    recordReference: randomUUID().toUpperCase(),
    operationId: randomUUID(),
  }
  const refunded = await send(finance, 'POST', 'manager', refund)
  expect(refunded.statusCode, refunded.body).toBe(201)
  // A lost refund response must not post a second credit or restock another piece.
  const replay = await send(finance, 'POST', 'manager', refund)
  expect(replay.statusCode, replay.body).toBe(200)
  const ledger = await retail.query(
    `select e.kind, e.amount_paise::int as amount from commerce.payment_entries e
     join commerce.customer_orders o on o.id=e.order_id where o.reference=$1 order by e.kind`,
    [ref],
  )
  expect(ledger.rows).toEqual([
    { kind: 'payment', amount: total },
    { kind: 'refund', amount: refund.amountPaise },
  ])
  expect(await balance(item)).toEqual([1, 0, 0])
})

it('releases a cancelled parcel, handles partial cancellation and reserves an exchange replacement by barcode', async () => {
  const item = await shelf(2)
  const { ref, guestCode } = await confirmed(item, 2)
  const old = await parcel(ref, item, 2)
  await aftercare(ref, guestCode, item, 'cancellation', 1)
  expect(await balance(item)).toEqual([2, 0, 1])
  const picks = await send('/staff/billing/orders/' + ref + '/pieces', 'GET', 'packer')
  const remaining = picks.json().items.find((row: { state: string }) => row.state === 'allocated')
  expect((await scan(old, remaining.barcode)).statusCode).toBe(409)
  await dispatch(ref, await parcel(ref, item), [remaining.barcode])
  const shipmentId = (await send('/staff/billing/orders/' + ref + '/pieces', 'GET', 'packer'))
    .json()
    .items.find((row: { state: string }) => row.state === 'dispatched').shipment_id
  const caseId = await aftercare(ref, guestCode, item, 'exchange', 1, shipmentId)
  await inspect(caseId, remaining.barcode, 'damaged')
  expect((await fulfillment(ref, disposition(caseId, item, 0, 1))).statusCode).toBe(201)
  const replacement = await shelf()
  const cancelled = await parcel(ref, replacement, 1, caseId)
  expect(await balance(replacement)).toEqual([1, 0, 1])
  expect(
    (await fulfillment(ref, { action: 'cancel_shipment', shipmentId: cancelled, reason: 'Repack' })).statusCode,
  ).toBe(201)
  expect(await balance(replacement)).toEqual([1, 0, 0])
  const newParcel = await parcel(ref, replacement, 1, caseId)
  await expect(cashier(replacement)).rejects.toMatchObject({ code: 'PT409' })
  await dispatch(ref, newParcel, [replacement.barcode])
  expect(await balance(replacement)).toEqual([0, 0, 0])
})

it('enforces Billing grants, closed legacy login, customer isolation and read-only online inventory', async () => {
  const item = await shelf()
  const { ref } = await confirmed(item)
  expect((await send('/ready')).statusCode).toBe(200)
  const path = '/staff/billing/orders/' + ref + '/pieces'
  for (const [token, expected] of [
    ['', 401],
    ['unknown', 401],
    ['master', 403],
    ['customer', 403],
    ['packer', 200],
    ['manager', 200],
  ] as const) {
    const result = await send(path, 'GET', token)
    expect(result.statusCode, result.body).toBe(expected)
    if (expected !== 200) expect(result.body).not.toContain(item.barcode)
  }
  expect((await send('/staff/billing/products', 'GET', 'packer')).statusCode).toBe(403)
  expect((await send('/staff/inventory/receipts', 'POST', 'manager', {})).statusCode).toBe(404)
  expect((await send('/staff/login', 'POST', 'manager', {})).statusCode).toBe(404)
  const foreign = await send('/orders/guest', 'POST', '', { reference: ref, code: 'NOPE-NOPE-NOPE' })
  expect(foreign.statusCode).toBeGreaterThanOrEqual(400)
  expect(foreign.body).not.toContain('Test shopper')
  await retail.query('update user_roles set login_enabled=false where user_id=$1', [users.packer])
  try {
    expect((await send(path, 'GET', 'packer')).statusCode).toBe(403)
  } finally {
    await retail.query('update user_roles set login_enabled=true where user_id=$1', [users.packer])
  }
  await expect(pool.query('select * from public.inventory_items')).rejects.toMatchObject({ code: '42501' })
  await expect(pool.query('insert into physical_writes values($1,1)', [randomUUID()])).rejects.toMatchObject({
    code: '42501',
  })
  await expect(
    pool.query('update stock_balances set on_hand=100 where sku_id=$1', [item.skuId]),
  ).rejects.toMatchObject({ code: 'PT409' })
  expect(await balance(item)).toEqual([1, 0, 1])
})

it('keeps measured fabric, pooled labels, unmatched products, historic ranges and missing costs off the shelf', async () => {
  const fabric = await product('MT')
  const fabricNo = label()
  await receipt(fabric.id, fabricNo, 9)
  expect((await enroll(fabric.id, [fabricNo])).statusCode).toBe(409)
  const body = JSON.stringify({
    customer: { kind: 'walk-in' },
    lines: [{ inventoryNo: fabricNo, productId: fabric.id, quantity: 1.25, rate: 100 }],
    discount: 0,
    total: 125,
    paymentMode: 'UPI',
    received: 125,
  })
  await retail.query('select shop_checkout_invoice($1,$2,$3,current_date,$2::text::jsonb)', [
    randomUUID(),
    body,
    users.manager,
  ])
  expect(
    (await retail.query('select quantity::float8 from inventory_items where inventory_no=$1', [fabricNo]))
      .rows[0].quantity,
  ).toBe(7.75)
  const { id } = await product()
  const [single, lot, historic, noCost] = [label(), label(), label(), label()]
  await receipt(id, single)
  await receipt(id, lot, 3)
  await receipt(id, historic)
  await retail.query(
    'insert into inventory_items(product_id,inventory_no,quantity,received_quantity) values($1,$2,1,1)',
    [id, noCost],
  )
  await retail.query(
    "insert into legacy_purchase_receipts values($1,current_date,'QA','QA','QA',1,'NO',$2,$2)",
    [sequence, historic],
  )
  const shared = 'IN0017567'
  await retail.query(
    'insert into inventory_items(product_id,inventory_no,quantity,received_quantity,cost) select $1,$2,1,1,65.75 where not exists(select 1 from inventory_items where inventory_no=$2)',
    [id, shared],
  )
  expect(
    (
      await retail.query(
        'select commerce.eligible(i) as ok from public.inventory_items i where inventory_no=$1',
        [shared],
      )
    ).rows[0].ok,
  ).toBe(false)
  const preview = await send('/staff/billing/products/' + id + '/pieces', 'GET', 'manager')
  expect(preview.statusCode, preview.body).toBe(200)
  expect(preview.json().items.map((i: { inventory_no: string }) => i.inventory_no)).toEqual([single])
  for (const bad of [lot, historic, noCost, shared, (await shelf()).barcode]) {
    const blocked = await enroll(id, [single, bad])
    expect(blocked.statusCode, blocked.body).toBe(409)
    expect((await retail.query('select 1 from commerce.shelf where billing_id=$1', [id])).rowCount).toBe(0)
  }
  expect((await retail.query('select 1 from commerce.listings where billing_id=$1', [id])).rowCount).toBe(0)
})

it('replays Billing receipts and additional barcode enrollment without duplicating a product or a balance', async () => {
  const item = await shelf()
  const op = randomUUID()
  const newLabel = label()
  const first = await receipt(item.id, newLabel, 1, op)
  expect((await receipt(item.id, newLabel, 1, op)).rows[0].id).toBe(first.rows[0].id)
  expect(await balance(item)).toEqual([1, 0, 0])
  const attach = () =>
    send('/staff/billing/pieces', 'POST', 'manager', {
      billingId: item.id,
      skuId: item.skuId,
      barcode: newLabel,
    })
  const [one, two] = await Promise.all([attach(), attach()])
  expect(one.statusCode, one.body).toBe(200)
  expect(two.json()).toEqual(one.json())
  expect(await balance(item)).toEqual([2, 0, 0])
  const other = await shelf()
  expect(
    (
      await send('/staff/billing/pieces', 'POST', 'manager', {
        billingId: item.id,
        skuId: other.skuId,
        barcode: newLabel,
      })
    ).statusCode,
  ).toBe(409)
  const { ref } = await confirmed(item)
  const [reserved, free] = item.barcode < newLabel ? [item.barcode, newLabel] : [newLabel, item.barcode]
  await cashier({ ...item, barcode: free })
  expect(await balance(item)).toEqual([1, 0, 1])
  await expect(
    retail.query("select shop_adjust_stock(id,1,0,'sold',$2) from inventory_items where inventory_no=$1", [
      reserved,
      users.manager,
    ]),
  ).rejects.toMatchObject({ code: 'PT409' })
  await expect(
    retail.query('update inventory_items set inventory_no=$2 where inventory_no=$1', [reserved, label()]),
  ).rejects.toMatchObject({ code: 'PT409' })
  await expect(
    retail.query('update inventory_items set cost=1 where inventory_no=$1', [reserved]),
  ).rejects.toMatchObject({ code: 'PT409' })
  expect((await transition(ref, 'cancel')).statusCode).toBe(200)
  expect(await balance(item)).toEqual([1, 0, 0])
})

it('POS vs POS and web vs web each have one winner, and a POS return restores availability exactly once', async () => {
  const item = await shelf()
  const sales = await Promise.allSettled([cashier(item), cashier(item)])
  expect(sales.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect((await winners(item)).pos).toBe(1)
  const {
    rows: [line],
  } = await retail.query('select id,invoice_id from invoice_lines where product_id=$1', [item.id])
  const op = randomUUID()
  for (let i = 0; i < 2; i++)
    await retail.query("select shop_return_invoice_line_once($1,'same',$2,$3,$4,1,100,0,0)", [
      op,
      users.manager,
      line.invoice_id,
      line.id,
    ])
  expect(await balance(item)).toEqual([1, 0, 0])
  const [a, b] = await Promise.all([prepare(item), prepare(item)])
  const orders = await Promise.all([a.place(), b.place()])
  expect(orders.map((r) => r.statusCode).sort()).toEqual([201, 409])
  expect((await winners(item)).web).toBe(1)
  const ref = orders.find((r) => r.statusCode === 201)!.json().order.reference
  const winner = orders[0].statusCode === 201 ? a : b
  const loser = winner === a ? b : a
  const foreign = await send('/checkout/recovery', 'POST', loser.cookie, { quoteId: winner.quoteId })
  expect(foreign.statusCode).toBe(404)
  expect(foreign.body).not.toContain(ref)
})

it('keeps two sizes distinct, supports a separate online price, and rolls back a multi-piece allocation when one piece is locked', async () => {
  const { id } = await product()
  const first = label(),
    second = label()
  await receipt(id, first)
  await receipt(id, second)
  const body = draft(id, [first])
  const result = await send('/staff/billing/listings', 'POST', 'manager', {
    ...body,
    variants: [
      ...body.variants,
      {
        ...body.variants[0],
        size: 'S',
        code: 'SIZE-S-' + key.toUpperCase(),
        labels: [second],
        pricePaise: 9999,
      },
    ],
  })
  expect(result.statusCode, result.body).toBe(201)
  const saved = await update(result.json(), 'published')
  expect(saved.skus.find((s) => s.size === 'S')?.pricePaise).toBe(9999)
  const item = await shelf(2)
  const { place } = await prepare(item, 2)
  const client = await retail.connect()
  try {
    await client.query('begin')
    await client.query('select id from inventory_items where inventory_no=$1 for update', [item.labels[1]])
    const result = await place()
    expect(result.statusCode, result.body).toBe(409)
    expect(await balance(item)).toEqual([2, 0, 0])
    expect(
      (
        await retail.query(
          'select 1 from commerce.claims c join commerce.shelf s on c.item_id=s.item_id where s.sku_id=$1',
          [item.skuId],
        )
      ).rowCount,
    ).toBe(0)
  } finally {
    await client.query('rollback')
    client.release()
  }
})

it('authorizes the dashboard, limits grants to active staff, audits changes and revokes access immediately', async () => {
  const path='/staff/billing/'
  const grant=(permission:string|null, employee=users.packer, token='manager')=>
    send(path+'team','PUT',token,{employee,permission})
  for (const page of ['dashboard','team','review','review?issues=all']) {
    const pageResult=await send(path+page,'GET','manager')
    expect(pageResult.statusCode,pageResult.body).toBe(200)
    expect((await send(path+page,'GET','packer')).statusCode).toBe(403)
  }
  expect((await grant('viewer',users.packer,'packer')).statusCode).toBe(403)
  expect((await grant('inventory',users.master)).statusCode).toBe(409)
  expect((await grant('admin')).statusCode).toBe(400)
  try {
    expect((await grant('viewer')).statusCode).toBe(200)
    expect((await send(path+'session','GET','packer')).json().role).toBe('viewer')
    expect((await send('/staff/orders','GET','packer')).statusCode).toBe(403)
    expect((await send('/staff/inventory','GET','packer')).statusCode).toBe(200)
    expect((await send('/staff/catalog','GET','packer')).statusCode).toBe(403)
    expect((await grant(null)).statusCode).toBe(200)
    expect((await send('/staff/catalog','GET','packer')).statusCode).toBe(403)
    expect((await send(path+'session','GET','packer')).statusCode).toBe(403)
  } finally { expect((await grant('inventory')).statusCode).toBe(200) }
  expect((await retail.query("select 1 from commerce.catalog_audit where action='billing.access' and entity_id=$1",[users.packer])).rowCount).toBe(3)
})

it('links new variants and searches all counted labels without changing the original identity',async()=>{
  const item=await shelf(2)
  const extra=label()
  await receipt(item.id,extra)
  const {id:_,...sku}=item.published.skus[0]
  const published=await update({...item.published,skus:[...item.published.skus,{...sku,code:'V-'+extra,barcode:extra,size:'L'}]},'published')
  expect(published.skus).toHaveLength(2)
  const found=await send('/staff/inventory?search='+item.labels[1],'GET','manager')
  expect(found.json().skus[0].id).toBe(item.skuId)
  const {id:_product,...input}=published
  const changed=await send('/staff/catalog/products/'+published.slug,'PUT','manager',{...input,skus:input.skus.map(v=>v.id===item.skuId?{...v,barcode:item.labels[1]}:v)})
  expect(changed.statusCode).toBe(409)
})

// Run the independently built customer site against the same shared shelf.
it.skipIf(!process.env.LC_STOREFRONT_DIST)(
  'places desktop and mobile orders from the original React storefront and recovers a lost response',
  async () => {
    const { symlink, unlink, access } = await import('node:fs/promises')
    const { chromium } = await import('playwright')
    const root = process.env.LC_STOREFRONT_DIST!
    await access(join(root, 'index.html'))
    const port = randomInt(50000, 55000)
    const base = 'http://127.0.0.1:' + port
    await symlink(root, 'dist', 'dir')
    try {
      const shop = await createApp(
        db,
        { ...config(), PUBLIC_ORIGIN: base, PORT: port, SERVE_STOREFRONT: '1' },
        undefined,
        async () => null,
      )
      try {
        await shop.listen({ host: '127.0.0.1', port })
        const browser = await chromium.launch({ headless: true })
        try {
          for (const mobile of [false, true]) {
            const item = await shelf()
            const context = await browser.newContext({
              baseURL: base,
              viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
              isMobile: mobile,
              hasTouch: mobile,
              reducedMotion: 'reduce',
            })
            const page = await context.newPage()
            page.setDefaultTimeout(8000)
            const failures: string[] = []
            page.on('pageerror', (e) => failures.push(e.message))
            await page.route('**/*', (r) =>
              new URL(r.request().url()).origin === base ? r.continue() : r.abort(),
            )
            await page.goto('/product/' + item.published.slug)
            await page.getByRole('button', { name: 'M', exact: true }).click()
            await page
              .getByRole('button', { name: 'Add to Bag', exact: true })
              .filter({ visible: true })
              .first()
              .click()
            await page.getByRole('dialog').getByRole('link', { name: 'Checkout' }).click()
            const fields = {
              email: 'browser@example.test',
              recipientName: 'Sample Visitor',
              phone: '9000000000',
              addressLine1: '12 Example lane',
              city: 'Mumbai',
              state: 'Maharashtra',
              pinCode: '400001',
            }
            for (const [name, value] of Object.entries(fields))
              await page.locator('.checkout-form input[name=' + name + ']').fill(value)
            await page.getByRole('button', { name: 'Review order' }).click()
            if (mobile)
              await page.route(
                '**/checkout/orders',
                async (route) => {
                  const accepted = await route.fetch()
                  expect(accepted.status()).toBe(201)
                  await route.abort()
                },
                { times: 1 },
              )
            await page.getByRole('button', { name: 'Request order' }).click()
            await page.getByLabel('Guest access code').waitFor()
            expect(failures).toEqual([])
            await expect(cashier(item)).rejects.toMatchObject({ code: 'PT409' })
            expect((await winners(item)).web).toBe(1)
            await context.close()
          }
        } finally {
          await browser.close()
        }
      } finally {
        await shop.close()
      }
    } finally {
      await unlink('dist')
    }
  },
  45000,
)

it('validates workbook matches, requires preview and replays parallel uploads without manufacturing stock', async () => {
  const template = await shelf()
  const { id } = await product()
  const barcode = label()
  await receipt(id, barcode)
  const { id: _productId, revision: _revision, skus, ...base } = template.published
  const { id: _variantId, ...variant } = skus[0]
  const sku = { ...variant, code: 'TEST-' + key.toUpperCase(), barcode }
  const entry = {
    action: 'create',
    product: { ...base, slug: 'bulk-' + key, skus: [sku] },
    opening: [{ code: sku.code, counted: 1, operationId: randomUUID() }],
  }
  const operationId = randomUUID(),
    reference = randomUUID()
  const batch = (dryRun: boolean, entries: object[] = [entry]) =>
    send('/staff/catalog/batches', 'POST', 'manager', { reference, operationId, entries, dryRun })
  expect((await batch(false)).statusCode).toBe(409)
  const rejected = await batch(true, [{ ...entry, opening: [{ ...entry.opening[0], counted: 2 }] }])
  expect(rejected.json().rows[0].success).toBe(false)
  const preview = await batch(true)
  expect(preview.json().rows[0].message).toContain(id)
  expect((await retail.query('select 1 from commerce.listings where billing_id=$1', [id])).rowCount).toBe(0)
  const altered = await batch(false, [{ ...entry, product: { ...entry.product, name: 'Changed' } }])
  expect(altered.statusCode, altered.body).toBe(409)
  const attempts = await Promise.all([batch(false), batch(false)])
  for (const r of attempts) expect(r.json().applied, r.body).toBe(true)
  expect((await retail.query('select 1 from inventory_items where product_id=$1', [id])).rowCount).toBe(1)
  const { rows } = await retail.query(
    'select p.published,b.on_hand from commerce.listings l join commerce.products p on p.id=l.product_id join commerce.skus s on s.product_id=p.id join commerce.stock_balances b on b.sku_id=s.id where l.billing_id=$1',
    [id],
  )
  expect(rows).toEqual([{ published: false, on_hand: 1 }])
})

it('validates bearer identity over loopback and rejects non-local configuration', async () => {
  const { createServer } = await import('node:http')
  const server = createServer((req, res) => {
    const valid =
      req.url === '/auth/v1/user' &&
      req.headers.apikey === 'synthetic' &&
      req.headers.authorization === 'Bearer fixture'
    res.writeHead(valid ? 200 : 401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: users.manager }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Loopback listener unavailable')
    const verify = localAuth('http://127.0.0.1:' + address.port, 'synthetic')
    expect(await verify('fixture')).toBe(users.manager)
    expect(await verify('invalid')).toBeNull()
    expect(() => localAuth('https://example.test', 'synthetic')).toThrow()
    for (const unsafe of [
      'postgres://example.test/lc_pilot_test',
      'postgres://127.0.0.1/production',
      'postgres://127.0.0.1/lc_pilot_test?host=example.test',
    ])
      expect(() => pilotUrl(unsafe)).toThrow()
    await expect(createApp(db, config())).rejects.toThrow('Billing session verification')
  } finally {
    server.close()
  }
})

it('keeps stock-free photo drafts private and maps a Billing group once on first publication', async () => {
  const { id, code } = await product()
  const missing = label()
  await retail.query(
    'insert into inventory_items(product_id,inventory_no,quantity,received_quantity) values($1,$2,1,1)',
    [id, missing],
  )
  const search = await send('/staff/billing/products?q=' + code, 'GET', 'manager')
  expect(search.json().items[0]).toMatchObject({ id, available_labels: 1, ready: 0 })
  const preview = await send('/staff/billing/products/' + id + '/pieces', 'GET', 'manager')
  expect(preview.json()).toEqual({ items: [], issues: [{ reason: 'Missing purchase cost', count: 1 }] })
  const create = (billingId: string) =>
    send('/staff/billing/listings', 'POST', 'manager', {
      billingId,
      slug: 'draft-' + billingId,
      variants: [],
    })
  const created = await create(id)
  expect(created.statusCode, created.body).toBe(201)
  const saved = await update(created.json(), 'draft')
  expect(saved.skus).toEqual([])
  expect(saved.gallery[0].image).toBe(image)
  expect(saved.collection).toBe('shop-all')
  expect((await create(id)).statusCode).toBe(409)
  const { id: listingId, ...input } = saved
  const lookup = await send('/staff/billing/products?listingId=' + listingId, 'GET', 'manager')
  expect(lookup.json().items).toHaveLength(1)
  const failed = await send('/staff/catalog/products/' + saved.slug, 'PUT', 'manager', {
    ...input,
    status: 'published',
  })
  expect(failed.statusCode, failed.body).toBe(400)
  expect((await send('/products/' + saved.slug)).statusCode).toBe(404)
  const status = async () =>
    (await retail.query('select published from commerce.categories where billing_group_id=$1', [group])).rows
  expect(await status()).toEqual([{ published: false }])
  const second = await create((await product()).id)
  expect(second.json().category).toBe(saved.category)
  const barcode = label()
  await receipt(id, barcode)
  await update(
    {
      ...saved,
      skus: [
        {
          code,
          barcode,
          color: 'Rose',
          size: 'M',
          hex: '#123456',
          pricePaise: 10000,
          lowStockThreshold: 1,
          active: true,
        },
      ],
    },
    'published',
  )
  expect(await status()).toEqual([{ published: true }])
  expect((await send('/products/' + saved.slug)).json().skus[0].available).toBe(true)
  expect(
    (await retail.query('select cost from inventory_items where inventory_no=$1', [missing])).rows[0].cost,
  ).toBeNull()
})

it('blocks republishing a piece already sold at the till', async () => {
  const item = await shelf()
  const saved = await update(item.published, 'draft')
  await cashier(item)
  const { id: _, ...input } = saved
  const result = await send('/staff/catalog/products/' + saved.slug, 'PUT', 'manager', {
    ...input,
    status: 'published',
  })
  expect(result.statusCode, result.body).toBe(409)
  const bulk = await send('/staff/catalog/batches', 'POST', 'manager', {
    operationId: randomUUID(),
    reference: randomUUID(),
    dryRun: true,
    entries: [{ action: 'status', slug: saved.slug, revision: saved.revision, status: 'published' }],
  })
  expect(bulk.json().rows[0].success, bulk.body).toBe(false)
  expect((await send('/products/' + saved.slug)).statusCode).toBe(404)
})

it('respects a manually renamed and unpublished mapped category', async () => {
  const { id } = await product()
  const groupId = randomUUID()
  await retail.query('insert into product_groups(id,code,name) values($1,$2,$3)', [
    groupId,
    groupId.slice(0, 8),
    'Pilot ' + key,
  ])
  await retail.query('update products set group_id=$1 where id=$2', [groupId, id])
  const barcode = label()
  await receipt(id, barcode)
  const { category: _, ...body } = draft(id, [barcode])
  const created = await send('/staff/billing/listings', 'POST', 'manager', body)
  expect(created.statusCode, created.body).toBe(201)
  const { id: listingId, ...input } = created.json<AdminProduct>()
  const edited = await send('/staff/catalog/taxonomy/categories/' + input.category, 'PUT', 'manager', {
    slug: input.category,
    name: 'Shop display name',
    status: 'draft',
    position: 0,
    description: '',
    detail: null,
  })
  expect(edited.statusCode, edited.body).toBe(200)
  const saved = await update({ id: listingId, ...input }, 'draft')
  const { id: ignored, ...request } = saved
  const publish = await send('/staff/catalog/products/' + saved.slug, 'PUT', 'manager', {
    ...request,
    status: 'published',
  })
  expect(publish.statusCode, publish.body).toBe(400)
  expect(publish.body).toContain('published category')
  expect((await retail.query('select name from product_groups where id=$1', [groupId])).rows[0].name).toBe(
    'Pilot ' + key,
  )
})

it('restricts operations history and report downloads to Billing administrators', async () => {
  for (const endpoint of [
    '/staff/operations-audit',
    '/staff/growth-report?start=2026-12-01&end=2026-12-19&format=csv',
  ]) {
    const allowed = await send(endpoint, 'GET', 'manager')
    expect(allowed.statusCode, allowed.body).toBe(200)
    for (const role of ['packer', 'master'] as const) {
      expect((await send(endpoint, 'GET', role)).statusCode).toBe(403)
    }
  }
})
