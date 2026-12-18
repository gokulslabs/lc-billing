import type { ProductInput, AdminProduct } from '../../api/catalog/contracts.js'
import { productInput } from '../../api/catalog/contracts.js'
import type { BulkBatch, BulkEntry } from '../../api/catalog/bulk-contracts.js'
import { bulkSlug, catalogueBatchLimit, catalogueBodyLimit } from '../../api/catalog/bulk-contracts.js'
import { strFromU8, unzipSync, zipSync } from 'fflate'

export const columns = [
  'Product Code', 'Product Name', 'Subtitle', 'Category Slug', 'Collection Slug', 'Description',
  'Fabric', 'Care Instructions', 'Dispatch Information', 'Size Guide', 'SKU Code', 'Barcode',
  'Colour', 'Swatch Hex', 'Size', 'Regular Price INR', 'Sale Price INR', 'Opening On Hand',
  'Location Code', 'Low Stock Threshold', 'Active',
] as const

export const priceColumns = ['Product Code', 'SKU Code', 'Barcode', 'Revision', 'Current Regular INR', 'Current Sale INR',
  'Regular Price INR', 'Sale Price INR', 'Clear Sale Price'] as const

export const countColumns = ['Product Code', 'SKU Code', 'Barcode', 'Opening On Hand', 'Location Code'] as const
const maxFile = 16 * 1024 * 1024
const maxExpanded = 48 * 1024 * 1024
const maxRows = 60001
const maxColumns = 70
const code = /^[A-Z0-9][A-Z0-9-]{1,63}$/

export type Cells = string[][]
export type Sheet = { sheet: string; data: Cells }
export type Issue = { row: number; column: string; message: string }
export type Defaults = { care: string; dispatch: string; sizeGuide: string }
export type Draft = { code: string; row: number; product: ProductInput; skuRows: Record<string,number>; quantities: { code: string; counted: number; row: number }[] }

export const productSlug = (value: string) => value.toLowerCase().replace(/-+/g, '-').replace(/-$/, '')
export const excelMoney = (paise: number) => (paise / 100).toFixed(2)
export const moneyPaise = (input: string) => {
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(input)) return undefined
  const [whole, fraction = ''] = input.split('.')
  const total = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return total <= 2147483647 ? total : undefined
}
export const integerCount = (input: string, limit = 2147483647) =>
  /^\d{1,10}$/.test(input) && Number(input) <= limit ? Number(input) : undefined

function parseCsv(text: string): Cells {
  const source = text.replace(/^\uFEFF/, '')
  const rows: Cells = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let closed = false
  const addCell = () => {
    if (row.length === maxColumns) throw new Error('The CSV has too many columns.')
    row.push(cell)
    cell = ''
    closed = false
  }
  const addRow = () => {
    addCell()
    rows.push(row)
    if (rows.length > maxRows) throw new Error('Use at most 60,000 spreadsheet data rows.')
    row = []
  }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') { quoted = false; closed = true }
      else cell += ch
    } else if (ch === ',') addCell()
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i+1] === '\n') i++
      addRow()
    } else if (ch === '"' && !cell && !closed) quoted = true
    else {
      if (closed || ch === '"') throw new Error('Check quotes in CSV row ' + (rows.length + 1) + '.')
      cell += ch
    }
    if (cell.length > 20000) throw new Error('A spreadsheet cell exceeds 20,000 characters.')
  }
  if (quoted) throw new Error('Close the quoted value in CSV row ' + (rows.length + 1) + '.')
  if (row.length || cell || closed) addRow()
  return rows
}

export async function readWorkbook(file: File): Promise<Sheet[]> {
  if (!file.size || file.size > maxFile) throw new Error('Choose a CSV or Excel workbook up to 16 MiB.')
  if (/\.csv$/i.test(file.name)) return [{ sheet: 'Catalogue', data: parseCsv(await file.text()) }]
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Choose a .xlsx or .csv file.')
  const data = new Uint8Array(await file.arrayBuffer())
  const seen = new Set<string>()
  let total = 0
  const files = unzipSync(data, { filter: member => {
    total += Math.max(member.size, member.originalSize)
    if (total > maxExpanded || seen.size >= 256) throw new Error('The expanded workbook is too large. Remove unrelated sheets or embedded files.')
    if (seen.has(member.name) || /(?:^|\/)\.\.(?:\/|$)|\\|^[\/]/.test(member.name)) throw new Error('Invalid workbook entries.')
    seen.add(member.name)
    return true
  } })
  if (!files['xl/workbook.xml']) throw new Error('This file is missing its Excel workbook data.')
  for (const [name, bytes] of Object.entries(files)) {
    if (/(?:externalLinks|vbaProject|embeddings)\//i.test(name) || /vbaProject\.bin$/i.test(name)) {
      throw new Error('Use a workbook with values only. Remove linked or embedded files and macros.')
    }
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) continue
    const xml = strFromU8(bytes)
    if (xml.includes('\0')) throw new Error('Save the workbook as a standard .xlsx file.')
    const formula = /<(?:[\w.-]+:)?f(?:\s|>|\/)/i
    if (formula.test(xml)) throw new Error('Replace spreadsheet formulas with their values before uploading.')
    for (const m of xml.matchAll(/\br="([A-Z]{0,3})(\d+)"/g)) {
      const column = [...m[1]].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
      if (Number(m[2]) > maxRows || column > maxColumns) throw new Error('Use at most 60,000 data rows and 70 columns per sheet.')
    }
  }
  // Pass the reader a normalized archive so it cannot expand unchecked original entries.
  const archive = zipSync(files, { level: 0 })
  const { default: readXlsx } = await import('read-excel-file/browser')
  const sheets = await readXlsx(archive, { parseNumber: value => value })
  return sheets.map(({ sheet, data }) => ({
    sheet, data: data.map(row => row.map(value => value == null ? '' : String(value))),
  }))
}

export function sheetRows(rows: Cells, required: readonly string[]) {
  const header = rows[0] ?? []
  const lookup = new Map<string, number>()
  header.forEach((name, index) => {
    const key = name.trim().toLowerCase()
    if (!key) return
    if (lookup.has(key)) throw new Error('Duplicate column ' + name + '.')
    lookup.set(key, index)
  })
  for (const name of required) if (!lookup.has(name.toLowerCase())) throw new Error('Missing column ' + name + '.')
  return rows.slice(1).flatMap((cells, offset) => cells.some(value => value.trim()) ? [{
    row: offset + 2,
    get: (column: string) => (cells[lookup.get(column.toLowerCase()) ?? -1] ?? '').trim(),
  }] : [])
}

export function validateDrafts(rows: Cells, defaults: Defaults, locationCode: string) {
  const issues: Issue[] = []
  const products = new Map<string, Draft>()
  const used = new Map<string, number>()
  for (const { row, get } of sheetRows(rows, columns)) {
    const invalidColumns = new Set<string>()
    const error = (column: string, message: string) => { invalidColumns.add(column); issues.push({ row, column, message }) }
    const key = get('Product Code').toUpperCase()
    const sku = get('SKU Code').toUpperCase()
    const barcode = get('Barcode').toUpperCase()
    for (const [column, value] of [['Product Code', key], ['SKU Code', sku], ['Barcode', barcode]]) {
      if (!code.test(value)) error(column, 'Enter 2–64 letters, digits or hyphens. Start with a letter or digit.')
      if (column !== 'Product Code') {
        const identity = column + ':' + value
        const previous = used.get(identity)
        if (value && previous) error(column, 'This identifier is already on row ' + previous + '.')
        if (value && !previous) used.set(identity,row)
      }
    }
    const regular = moneyPaise(get('Regular Price INR'))
    const saleCell = get('Sale Price INR')
    const sale = saleCell ? moneyPaise(saleCell) : null
    if (regular === undefined) error('Regular Price INR', 'Enter a non-negative price in rupees with up to two decimals.')
    if (sale === undefined || (sale !== null && regular !== undefined && sale >= regular)) {
      error('Sale Price INR', 'Enter a price below regular price with up to two decimals, or leave it blank.')
    }
    const stock = get('Opening On Hand')
    const quantity = stock ? integerCount(stock) : undefined
    if (stock && quantity === undefined) error('Opening On Hand', 'Enter a non-negative whole quantity or leave blank.')
    if (stock && !locationCode) error('Location Code', 'Choose a stock location before reviewing quantities.')
    if (stock && get('Location Code') && get('Location Code').toUpperCase() !== locationCode) {
      error('Location Code', 'This row must match the selected stock location.')
    }
    const low = integerCount(get('Low Stock Threshold') || '2', 100000)
    if (low === undefined) error('Low Stock Threshold', 'Enter a whole number from 0 to 100,000.')
    const active = (get('Active') || 'TRUE').toUpperCase()
    if (active !== 'TRUE' && active !== 'FALSE') error('Active', 'Use TRUE or FALSE.')
    const base = {
      slug: productSlug(key), name: get('Product Name'), subtitle: get('Subtitle') || get('Product Name'),
      category: get('Category Slug'), collection: get('Collection Slug'), description: get('Description'), fabric: get('Fabric'),
      care: get('Care Instructions') || defaults.care, dispatch: get('Dispatch Information') || defaults.dispatch,
      sizeGuide: get('Size Guide') || defaults.sizeGuide,
      sizeChart: [], gallery: [], position: 0, status: 'draft' as const,
    }
    const variant = {
      code: sku, barcode, color: get('Colour'), hex: get('Swatch Hex') || '#2b1929', size: get('Size'),
      pricePaise: regular ?? 0, salePaise: sale ?? null, active: active === 'TRUE', lowStockThreshold: low ?? 0,
    }
    const productFields = {
      slug: 'Product Code', name: 'Product Name', subtitle: 'Subtitle', category: 'Category Slug', collection: 'Collection Slug',
      description: 'Description', fabric: 'Fabric', care: 'Care Instructions', dispatch: 'Dispatch Information', sizeGuide: 'Size Guide',
    } as const
    const variantFields: Record<string,string> = {code:'SKU Code',barcode:'Barcode',color:'Colour',hex:'Swatch Hex',size:'Size'}
    const validated = productInput.safeParse({ ...base, skus:[variant] })
    if (!validated.success) for (const issue of validated.error.issues) {
      const key = issue.path[0]
      const column = key === 'skus' ? variantFields[String(issue.path[2])] : productFields[key as keyof typeof productFields]
      if (column && !invalidColumns.has(column)) error(column, issue.message)
    }
    const previous = products.get(base.slug)
    if (!previous) {
      products.set(base.slug, { code:key, row, skuRows:{[sku]:row}, product:{ ...base, skus:[variant] }, quantities: quantity === undefined ? [] : [{code:sku,counted:quantity,row}] })
      continue
    }
    if (previous.code !== key) error('Product Code', 'Two product codes produce the same URL.')
    for (const field of Object.keys(productFields) as (keyof typeof productFields)[]) {
      if (previous.product[field] !== base[field]) error(productFields[field], 'Use the same value for every variant of this product.')
    }
    if (previous.product.skus.length >= 60) { error('SKU Code', 'A product can have at most 60 variants.'); continue }
    for (const existing of previous.product.skus) {
      if (existing.color.toLowerCase() !== variant.color.toLowerCase()) continue
      if (existing.size.toLowerCase() === variant.size.toLowerCase()) { error('Size', 'This colour and size already exist on the product.'); break }
      if (existing.color !== variant.color || existing.hex.toLowerCase() !== variant.hex.toLowerCase()) {
        error('Colour', 'Use the same spelling and swatch for this colour.'); break
      }
    }
    previous.product.skus.push(variant)
    previous.skuRows[sku]=row
    if (quantity !== undefined) previous.quantities.push({ code: sku, counted:quantity, row })
  }
  if (!products.size) issues.push({row:1,column:'Product Code',message:'Add at least one product.'})
  return { drafts:[...products.values()], issues }
}

export function batches(entries: BulkEntry[], reference: string) {
  const result: BulkBatch[] = []
  const rejected: string[] = []
  const encoder = new TextEncoder()
  const make = ():BulkBatch => ({ reference, operationId: crypto.randomUUID(), dryRun:false, entries:[] })
  let batch = make()
  let size = encoder.encode(JSON.stringify(batch)).length
  for (const entry of entries) {
    const bytes = encoder.encode(JSON.stringify(entry)).length + 1
    if (bytes + 200 > catalogueBodyLimit) { rejected.push(bulkSlug(entry)); continue }
    if (batch.entries.length >= catalogueBatchLimit || size + bytes > catalogueBodyLimit) {
      result.push(batch); batch = make(); size = encoder.encode(JSON.stringify(batch)).length
    }
    batch.entries.push(entry); size += bytes
  }
  if (batch.entries.length) result.push(batch)
  return { result, rejected }
}

export function csvDownload(filename: string, rows: readonly (readonly (string|number)[])[]) {
  const quote = (raw: string|number) => {
    const value = String(raw)
    const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(value) ? "'" + value : value
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const file = new Blob(['\uFEFF' + rows.map(row => row.map(quote).join(',')).join('\r\n')], { type:'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function excelDownload(filename: string, name: string, header: readonly string[], rows: readonly (readonly (string|number)[])[],
  instructions?: readonly string[], example?: readonly (readonly (string|number)[])[]) {
  const { default: writeXlsx } = await import('write-excel-file/browser')
  const data = [header.map(value => ({ value, fontWeight:'bold' as const, color:'#ffffff', backgroundColor:'#612335' })),
    ...rows.map(row => row.map(value => typeof value === 'number' ? {value,type:Number} : {value,type:String,format:'@'}))]
  await writeXlsx([
    { sheet:name, data, columns:header.map(value=>({width: Math.max(17,value.length+3)})), stickyRowsCount:1 },
    ...instructions ? [{ sheet:'Instructions', data:instructions.map(value => [{value,type:String}]), columns:[{ width:110 }] }] : [],
    ...example ? [{ sheet:'Examples', data:[data[0], ...example.map(row=>row.map(value=>({value})))], columns:header.map(value=>({width: Math.max(17,value.length+3)})) }] : [],
  ]).toFile(filename)
}

export const catalogueRows = (items: AdminProduct[]) => items.flatMap(p => p.skus.map(sku => [
  p.slug.toUpperCase(), p.name, p.subtitle, p.category, p.collection, p.description, p.fabric, p.care, p.dispatch, p.sizeGuide,
  sku.code, sku.barcode, sku.color, sku.hex, sku.size, excelMoney(sku.pricePaise),
  sku.salePaise == null ? '' : excelMoney(sku.salePaise), '', '', sku.lowStockThreshold, String(sku.active).toUpperCase(),
]))
export const priceRows = (items: AdminProduct[]) => items.flatMap(p => p.skus.map(sku => [
  p.slug.toUpperCase(), sku.code, sku.barcode, p.revision, excelMoney(sku.pricePaise),
  sku.salePaise == null ? '' : excelMoney(sku.salePaise), '', '', '',
]))
