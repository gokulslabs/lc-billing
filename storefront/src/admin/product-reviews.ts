import type { AdminProduct } from '../../api/catalog/contracts'
import type { BulkEntry } from '../../api/catalog/bulk-contracts'
import { countColumns, excelMoney, integerCount, moneyPaise, priceColumns, productSlug, sheetRows, type Cells } from './workbook'

type Price = Extract<BulkEntry,{action:'prices'}>['changes'][number]
type Count = Extract<BulkEntry,{action:'reconcile'}>['counts'][number]
export type ReviewLine = {row:number;sku:string;summary:string;entry:BulkEntry}

export const cartesianStatus=(items:AdminProduct[],status:'draft'|'published'):BulkEntry[]=>
  items.filter(item=>item.status!==status).map(item=>({action:'status',slug:item.slug,revision:item.revision,status}))

function identify(map:Map<string,AdminProduct>,row:number, get:(col:string)=>string) {
  const item=map.get(productSlug(get('Product Code')))
  const sku=item?.skus.find(variant=>variant.code===get('SKU Code').toUpperCase()&&variant.barcode===get('Barcode').toUpperCase())
  if(!item||!sku?.id)throw new Error('Row '+row+' · Product Code, SKU Code or Barcode does not match the selected catalogue.')
  return {item,sku,id:sku.id}
}

export function priceChangesFor(data:Cells,items:AdminProduct[]):ReviewLine[] {
  const map=new Map(items.map(item=>[item.slug,item]))
  const format=(value:number|null|undefined)=>value==null?'none':'₹'+excelMoney(value)
  return sheetRows(data,priceColumns).flatMap(({get,row})=>{
    const regular=get('Regular Price INR')
    const sale=get('Sale Price INR')
    const clear=get('Clear Sale Price').toUpperCase()
    if(!regular&&!sale&&clear!=='TRUE'&&(!clear||clear==='FALSE'))return []
    const {item,sku}=identify(map,row,get)
    if(integerCount(get('Revision'))!==item.revision) throw new Error('Row '+row+' · Revision changed. Download a fresh price template.')
    if(clear&&clear!=='TRUE'&&clear!=='FALSE')throw new Error('Row '+row+' · Clear Sale Price must be TRUE, FALSE or blank.')
    if(clear==='TRUE'&&sale)throw new Error('Row '+row+' · Leave Sale Price INR blank when clearing a sale.')
    const pricePaise=regular?moneyPaise(regular):undefined
    const salePaise=clear==='TRUE'?null:sale?moneyPaise(sale):undefined
    if(regular&&pricePaise===undefined)throw new Error('Row '+row+' · Enter a valid Regular Price INR.')
    const finalSale=salePaise===undefined?sku.salePaise:salePaise
    if((sale&&salePaise===undefined)||(finalSale!=null&&finalSale>=(pricePaise??sku.pricePaise))) {
      throw new Error('Row '+row+' · Sale Price INR must be below the regular price. Clear the sale explicitly if needed.')
    }
    const entry:BulkEntry={action:'prices',slug:item.slug,revision:item.revision,changes:[{code:sku.code,pricePaise,salePaise}]}
    return [{row,sku:sku.code,entry,summary:'Regular '+format(sku.pricePaise)+' → '+format(pricePaise??sku.pricePaise)
      +' · Sale '+format(sku.salePaise)+' → '+format(finalSale)}]
  })
}

export function stockCountsFor(data:Cells,items:AdminProduct[],location:{id:string;code:string},current:Map<string,number>):ReviewLine[] {
  const map=new Map(items.map(item=>[item.slug,item]))
  return sheetRows(data,countColumns).flatMap(({get,row})=>{
    const raw=get('Opening On Hand')
    if(!raw)return []
    const {item,sku,id}=identify(map,row,get)
    if(get('Location Code').toUpperCase()!==location.code)throw new Error('Row '+row+' · Location Code must match the selected location.')
    const counted=integerCount(raw)
    if(counted===undefined)throw new Error('Row '+row+' · Enter a whole count in Opening On Hand.')
    const expected=current.get(id)??0
    const entry:BulkEntry={action:'reconcile',slug:item.slug,revision:item.revision,locationId:location.id,
      counts:[{code:sku.code,counted,expected,operationId:crypto.randomUUID()}]}
    return [{row,sku:sku.code,entry,summary:'On hand '+expected+' → '+counted}]
  })
}

export function duplicateCell(lines:ReviewLine[]) {
  if(!lines.length)throw new Error('No changes were entered in the workbook.')
  const used=new Set<string>()
  const groups=new Map<string,BulkEntry>()
  for(const line of lines){
    if(used.has(line.sku))throw new Error('Row '+line.row+' · SKU Code appears more than once.')
    used.add(line.sku)
    const entry=line.entry
    if(entry.action!=='prices'&&entry.action!=='reconcile')continue
    const group=groups.get(entry.slug)
    if(!group)groups.set(entry.slug,entry)
    else if(group.action==='prices'&&entry.action==='prices')group.changes=[...group.changes,...entry.changes] as Price[]
    else if(group.action==='reconcile'&&entry.action==='reconcile')group.counts=[...group.counts,...entry.counts] as Count[]
  }
  return [...groups.values()]
}
