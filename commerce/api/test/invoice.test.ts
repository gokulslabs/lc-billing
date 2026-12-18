import { inflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { invoicePdf } from '../finance/invoice.js'
import { inclusiveTax } from '../orders/service.js'

type Order = Parameters<typeof invoicePdf>[0]
const now = new Date('2026-12-05T18:30:00Z')
const tax = { merchandiseTaxBps: 2345, deliveryTaxBps: 875, inclusive: true } as const
const line = { skuId: 'sample', slug: 'sample-silk', quantity: 99, unitPaise: 2147483647 }
const address = { recipientName: 'Āśā ज्‍ञाना। Anaïs', addressLine1: '12 रिद्धि मार्ग', addressLine2: '', city: 'Pune',
  state: 'Maharashtra', pinCode: '411001', country: 'IN', phone: '9876543210' } as const
const invoice = { number: 81, seller: { name: 'Sample Atelier', address: ['Pune, India'] }, issuedAt: now, orderId: 'sample', staffId: 'admin' }

function orderWith(lines: Order['snapshot']['lines']): Order {
  const merchandisePaise = lines.reduce((total, item) => total + item.quantity * item.unitPaise, 0)
  const deliveryPaise = 25001
  const totals = { merchandisePaise, deliveryPaise, totalPaise: merchandisePaise + deliveryPaise, currency: 'INR' as const,
    includedTaxPaise: inclusiveTax(merchandisePaise, tax.merchandiseTaxBps) + inclusiveTax(deliveryPaise, tax.deliveryTaxBps) }
  return { id: 'sample', quoteId: 'sample-quote', customerId: null, reference: 'LC-0123456789ABCDEF', status: 'confirmed',
    inventoryState: 'allocated', createdAt: now, reservationExpiresAt: now, snapshot: { address, lines, totals, tax, email: 'sample@example.test' } }
}

function streams(pdf: Buffer, reference: RegExp) {
  const document = pdf.toString('latin1')
  return [...document.matchAll(reference)].map(([, id]) => {
    const object = document.match(new RegExp(`^${id} 0 obj\\n[\\s\\S]*?stream\\n([\\s\\S]+?)\\nendstream`, 'm'))
    if (!object) throw new Error('PDF stream missing')
    return inflateSync(Buffer.from(object[1], 'latin1')).toString()
  })
}

it('keeps 50 long invoice lines and continuation totals within the printed page', async () => {
  const order = orderWith(Array.from({ length: 50 }, (_, index) => ({ ...line,
    code: `AUDIT-${index + 1}-` + 'W'.repeat(55), name: 'W'.repeat(120), color: 'W'.repeat(120), size: 'W'.repeat(120),
  })))
  const pdf = await invoicePdf(order, invoice)
  const pages = streams(pdf, /\/Contents (\d+) 0 R/g)
  expect(pages.length).toBeGreaterThan(1)
  for (const [index, page] of pages.entries()) {
    const baselines = [...page.matchAll(/^1 0 0 1 [\d.]+ ([\d.]+) Tm$/gm)].map(match => Number(match[1]))
    expect(baselines.length, `Page ${index + 1}`).toBeGreaterThan(3)
    // Remove the two footer runs. The invoice body must end above the footer rule.
    expect(Math.min(...baselines.slice(0, -2)), `Page ${index + 1}`).toBeGreaterThan(73)
  }
})

it('embeds a Devanagari danda alongside shaped text in a mixed-script invoice', async () => {
  const pdf = await invoicePdf(orderWith([{ ...line, code: 'AUDIT-SILK', name: 'Sāri | सिल्क।', color: 'Sage', size: 'M' }]), invoice)
  const maps = streams(pdf, /\/ToUnicode (\d+) 0 R/g).join('\n')
  expect(maps).toContain('<0964>')
})

it('maps Tamil characters in long mixed-script invoices and both dispatch documents', async () => {
  const { packingPdf } = await import('../fulfillment/packing.js')
  const item = { ...line, code: 'AUDIT-TAMIL', name: 'Tamil தமிழ் Devanagari रेशम', color: 'Sage', size: 'M' }
  const order = orderWith(Array.from({ length: 50 }, () => item))
  order.snapshot.address.recipientName = 'மீரா Mira मीरा'
  const pdf = await invoicePdf(order, { ...invoice, prefix: 'LC-TEST', sample: false })
  expect(pdf.toString()).toContain('LC-TEST-00000081')
  for (const content of [pdf, ...await Promise.all([true, false].map(picking => packingPdf(order.reference,
    order.snapshot.address, { id: 'sample', courier: 'Tamil தமிழ்', trackingNumber: 'QA-101',
      status: 'draft', exchangeId: null, createdAt: now.toISOString(), dispatchedAt: null, deliveredAt: null,
      lines: [{ ...item, returnable: 0, location: 'QA shelf' }] }, picking, { name: 'Sample boutique', phone: '' })))]) {
    const maps = streams(content, /\/ToUnicode (\d+) 0 R/g).join('\n').toLowerCase()
    expect(maps).toContain('0ba4')
    expect(maps).toContain('0bb4')
  }
})
