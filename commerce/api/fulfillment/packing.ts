import { createRequire } from 'node:module'
import { buffer } from 'node:stream/consumers'
import PDFDocument from 'pdfkit'
import type { OrderDetail } from '../orders/contracts.js'
import type { FulfillmentView } from './contracts.js'

const resolve = createRequire(import.meta.url).resolve
const font = (subset: string) => resolve(`@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-${subset}-400-normal.woff`)

export async function packingPdf(reference: string, address: OrderDetail['snapshot']['address'],
  shipment: FulfillmentView['shipments'][number], picking: boolean, business: { name: string; phone: string }) {
  const name = picking ? 'Picking list' : 'Packing slip'
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `${name} ${reference}` } })
  doc.registerFont('Latin', font('latin')).registerFont('Extended', font('latin-ext')).registerFont('Devanagari', font('devanagari'))
    .registerFont('Tamil', resolve('@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-400-normal.woff'))
  const data = buffer(doc)
  function text(value: string) {
    const runs: { font: string; text: string }[] = []
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    for (const { segment } of segmenter.segment(value.normalize('NFC'))) {
      const face = /\p{Script=Tamil}/u.test(segment) ? 'Tamil' : /[\p{Script_Extensions=Devanagari}₹]/u.test(segment) ? 'Devanagari'
        : /[\u0100-\u024f\u1e00-\u1eff]/u.test(segment) ? 'Extended' : 'Latin'
      const previous = runs.at(-1)
      if (previous?.font === face) previous.text += segment
      else runs.push({ font: face, text: segment })
    }
    runs.forEach((run, index) => doc.font(run.font).text(run.text, { continued: index < runs.length - 1 }))
  }
  doc.fontSize(10).fillColor('#782a38')
  text(business.name)
  if (business.phone) text(business.phone)
  doc.moveDown().font('Times-Roman').fontSize(34).fillColor('#231720').text(name)
  doc.moveDown(0.5).fontSize(11)
  text(`${reference} / Shipment ${shipment.id}`)
  text(`${shipment.courier} / ${shipment.trackingNumber}`)
  doc.moveDown()
  if (!picking) {
    text('DELIVER TO')
    for (const line of [address.recipientName, address.addressLine1, address.addressLine2,
      `${address.city}, ${address.state} ${address.pinCode}`, `India / ${address.phone}`].filter(Boolean)) text(line)
    doc.moveDown()
  }
  text('PIECES')
  for (const line of shipment.lines) {
    doc.moveDown(0.45)
    text(`${line.quantity} × ${line.name}`)
    text(`${line.code} / ${line.color} / ${line.size}${picking ? ` / ${line.location}` : ''}`)
  }
  doc.end()
  return data
}
