import { columns, integerCount, sheetRows, type Cells, type Sheet } from './workbook.js'

export function legacyGroups(sheets: Sheet[]) {
  const products = sheets.find(sheet => sheet.sheet.toLowerCase() === 'products')
  if (!products) return []
  return [...new Set(sheetRows(products.data,['Code','Group','Name','Unit','Price']).map(row=>row.get('Group')))].sort()
}

export function convertBoutiqueWorkbook(sheets: Sheet[], mapping: Record<string,{ category:string;collection:string }>,
  size: string, colour: string, locationCode: string, useVerifiedCounts: boolean) {
  const products = sheets.find(sheet => sheet.sheet.toLowerCase() === 'products')
  const stock = sheets.find(sheet => sheet.sheet.toLowerCase() === 'stock')
  if (!products) throw new Error('Choose an lc-billing workbook with a Products sheet.')
  const productRows = sheetRows(products.data,['Code','Group','Name','Unit','Price'])
  const stockRows = stock ? sheetRows(stock.data,['Inventory no.','Code','Unit','Quantity','Status']) : []
  const byCode = new Map<string,typeof stockRows>()
  for (const row of stockRows) {
    const key = row.get('Code').toUpperCase()
    const related = byCode.get(key) ?? []
    related.push(row)
    byCode.set(key,related)
  }
  const notes: {row:number; product:string; message:string}[] = []
  const data: Cells = [[...columns]]
  for (const item of productRows) {
    const group = mapping[item.get('Group')]
    const product = item.get('Code').toUpperCase()
    if (item.get('Unit').toUpperCase() !== 'NO') {
      notes.push({row:item.row,product,message:'Skipped measured or unknown units.'})
      continue
    }
    if (!group?.category || !group.collection) {
      notes.push({row:item.row,product,message:'Skipped unmapped product group.'})
      continue
    }
    const live = (byCode.get(product) ?? []).filter(row=>row.get('Status').toLowerCase()==='available')
    const single = live.length===1 && live[0].get('Unit').toUpperCase()==='NO' && integerCount(live[0].get('Quantity'))===1
      ? live[0] : undefined
    if (!single) notes.push({row:item.row,product,message:'Supply the barcode manually. Available piece or lot mapping is ambiguous or missing.'})
    data.push([
      product,item.get('Name'),'',group.category,group.collection,'','','','','',product,
      single?.get('Inventory no.') ?? '',colour,'',size,item.get('Price'),'',
      single && useVerifiedCounts ? '1' : '',single && useVerifiedCounts ? locationCode : '','','TRUE',
    ])
  }
  return { data, notes }
}
