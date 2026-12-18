import { createRequire } from 'node:module'
import { buffer } from 'node:stream/consumers'
import PDFDocument from 'pdfkit'
import type { orders } from '../orders/schema.js'
import { inclusiveTax } from '../orders/service.js'
import type { invoices } from './schema.js'
import { invoiceNumber } from './service.js'

const resolve = createRequire(import.meta.url).resolve
const latinFont = '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-latin-400-normal.woff'
const extendedLatinFont = '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-latin-ext-400-normal.woff'
const devanagariFont = '@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff'
const ink = '#2b1b26'
const oxblood = '#782a38'
const grouping = new Intl.NumberFormat('en-IN')
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function textRuns(word: string) {
  const runs: { text: string; font: string }[] = []
  for (const { segment } of graphemes.segment(word)) {
    // Script extensions cover shared punctuation, including the Devanagari danda.
    const font = /\p{Script=Tamil}/u.test(segment) ? 'Tamil' : /[\p{Script_Extensions=Devanagari}₹]/u.test(segment) ? 'Devanagari'
      : /[\u0100-\u024f\u1e00-\u1eff]/u.test(segment) ? 'Extended Latin' : 'Boutique'
    const previous = runs.at(-1)
    if (previous?.font === font) previous.text += segment
    else runs.push({ text: segment, font })
  }
  return runs
}
function amountText(amount: number) {
  const paise = BigInt(amount)
  return `${grouping.format(paise / 100n)}.${String(paise % 100n).padStart(2, '0')}`
}

export async function invoicePdf(order: typeof orders.$inferSelect, invoice: Omit<typeof invoices.$inferSelect, 'prefix' | 'sample'> & Partial<Pick<typeof invoices.$inferSelect, 'prefix' | 'sample'>>) {
  const reference = invoiceNumber(invoice.number, invoice.prefix)
  const sample = invoice.sample ?? true
  const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true,
    info: { Title: `Invoice ${reference}`, Author: invoice.seller.name, CreationDate: invoice.issuedAt } })
  doc.registerFont('Boutique', resolve(latinFont)).registerFont('Extended Latin', resolve(extendedLatinFont))
    .registerFont('Devanagari', resolve(devanagariFont))
    .registerFont('Tamil', resolve('@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-400-normal.woff'))
  const content = buffer(doc)
  const { address, lines, totals, tax } = order.snapshot
  const amountColumn = 389
  const maxWidth = 499
  const pageBottom = 754
  const rule = (y: number) => doc.strokeColor('#ddc9c5').lineWidth(0.6).moveTo(48, y).lineTo(547, y).stroke()
  function printText(value: string, x: number, y: number, width: number, draw = true) {
    // Shape words in their script and measure with the font that will draw them.
    const words = value.normalize('NFC').replace(/\s+/g, ' ').trim().split(' ')
    const start = y
    let left = x
    let pending = ''
    let active = ''
    const flush = () => {
      if (!pending) return
      doc.font(active)
      if (draw) doc.text(pending, left, y, { lineBreak: false })
      left += doc.widthOfString(pending)
      pending = ''
    }
    for (const word of words) {
      const chunks = textRuns(word)
      flush()
      const space = left > x ? doc.font('Boutique').widthOfString(' ') : 0
      const wordWidth = chunks.reduce((sum, chunk) => sum + doc.font(chunk.font).widthOfString(chunk.text), 0)
      if (left > x && left + space + wordWidth > x + width) { y += 14; left = x }
      else left += space
      for (const { text, font } of chunks) {
        active = font
        doc.font(font)
        if (wordWidth <= width) { pending = text; flush(); continue }
        for (const { segment } of graphemes.segment(text)) {
          if (left + doc.widthOfString(pending + segment) > x + width) { flush(); y += 14; left = x }
          pending += segment
        }
        flush()
      }
    }
    return y - start + 14
  }
  function pageHead(first: boolean) {
    doc.fillColor(oxblood).font('Boutique').fontSize(9).text('LADIES COLLECTIONS  /  ATELIER', 48, 48, { characterSpacing: 1.5 })
    doc.fillColor(ink).font('Times-Roman').fontSize(first ? 42 : 24).text(first ? 'Invoice' : `Invoice ${reference}`, 48, 72)
    if (!first) return 121
    doc.font('Boutique').fontSize(10).fillColor(oxblood)
    if (sample) doc.text('STAGING SAMPLE', amountColumn, 58, { width: 158, align: 'right' })
    doc.fillColor(ink).text(reference, amountColumn, 78, { width: 158, align: 'right' })
    doc.text(invoice.issuedAt.toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' }), amountColumn, 95, { width: 158, align: 'right' })
    doc.text(order.reference, amountColumn, 112, { width: 158, align: 'right' })
    rule(136)
    doc.fontSize(9).fillColor(oxblood).text('ISSUED BY', 48, 154).text('DELIVERY ADDRESS', 298, 154)
    doc.fontSize(10).fillColor(ink)
    let sellerY = 175
    for (const line of [invoice.seller.name, ...invoice.seller.address]) sellerY += printText(line, 48, sellerY, 230)
    let addressY = 175
    for (const line of [address.recipientName, address.addressLine1, address.addressLine2,
      `${address.city}, ${address.state} ${address.pinCode}`, `India  /  ${address.phone}`].filter(Boolean)) {
      addressY += printText(line, 298, addressY, 249)
    }
    return Math.max(sellerY, addressY) + 22
  }
  function columns(y: number) {
    doc.fillColor(oxblood).font('Boutique').fontSize(9).text('PIECE / SKU', 48, y)
      .text('QTY', 302, y, { width: 30, align: 'right' })
      .text('UNIT (INR)', 342, y, { width: 92, align: 'right' })
      .text('TOTAL (INR)', 452, y, { width: 95, align: 'right' })
    rule(y + 17)
    return y + 27
  }
  let y = pageHead(true)
  let tableStart = true
  for (const line of lines) {
    const variant = `${line.code} / ${line.color} / ${line.size}`
    doc.fontSize(10)
    const height = printText(line.name, 48, 0, 243, false)
    const description = printText(variant, 48, 0, 243, false)
    const rowHeight = height + description + 10
    if (y + (tableStart ? 27 : 0) + rowHeight > pageBottom) {
      doc.addPage()
      y = pageHead(false)
      tableStart = true
    }
    if (tableStart) { y = columns(y); tableStart = false }
    doc.fillColor(ink).fontSize(10)
    printText(line.name, 48, y, 243)
    printText(variant, 48, y + height, 243)
    doc.font('Boutique').text(String(line.quantity), 302, y, { width: 30, align: 'right' })
      .text(amountText(line.unitPaise), 342, y, { width: 92, align: 'right' })
      .text(amountText(line.quantity * line.unitPaise - (line.discountPaise ?? 0)), 452, y, { width: 95, align: 'right' })
    y += rowHeight
    rule(y - 5)
  }
  if (y > pageBottom - (totals.discountPaise ? 162 : 145)) { doc.addPage(); y = pageHead(false) }
  y += 10
  function total(label: string, amount: number) {
    doc.fillColor(ink).font('Boutique').fontSize(10).text(label, 234, y, { width: 198 })
      .text('INR ' + amountText(amount), 433, y, { width: 114, align: 'right' })
    y += 17
  }
  if (totals.discountPaise) {
    total(`Promotion ${order.snapshot.promotion?.code ?? ''}`, totals.discountPaise)
  }
  total(totals.discountPaise ? 'Merchandise after promotions' : 'Merchandise', totals.merchandisePaise)
  total('Delivery', totals.deliveryPaise)
  total(`Included merchandise tax (${tax.merchandiseTaxBps / 100}%)`, inclusiveTax(totals.merchandisePaise, tax.merchandiseTaxBps))
  total(`Included delivery tax (${tax.deliveryTaxBps / 100}%)`, inclusiveTax(totals.deliveryPaise, tax.deliveryTaxBps))
  total('Invoice total', totals.totalPaise)
  doc.fillColor(oxblood).fontSize(9).text((sample ? 'Staging sample. ' : '') + 'Tax is included. See the order for payment status.', 48, y + 8, { width: maxWidth })
  const pages = doc.bufferedPageRange()
  for (let index = 0; index < pages.count; index++) {
    doc.switchToPage(index)
    rule(772)
    doc.fillColor(oxblood).font('Boutique').fontSize(8).text(sample ? `${reference}  /  STAGING SAMPLE` : reference, 48, 781, { lineBreak: false })
    const number = `${index + 1} / ${pages.count}`
    doc.text(number, 547 - doc.widthOfString(number), 781, { lineBreak: false })
  }
  doc.end()
  return content
}
