import { useEffect, useRef, useState } from 'react'
import type { AdminProduct } from '../../api/catalog/contracts'
import { type BulkEntry, type BulkBatch, type BulkResult, bulkSlug } from '../../api/catalog/bulk-contracts'
import { cartesianStatus, duplicateCell, priceChangesFor, type ReviewLine } from './product-reviews'
import { requestBatch } from './onboarding-state'
import { notice } from './shared'
import { batches, catalogueRows, columns, csvDownload, excelDownload,
  priceColumns, priceRows, readWorkbook } from './workbook'

type Review = { label:string; tasks:BulkBatch[]; rows:ReviewLine[]; messages:BulkResult['rows']; applied:Record<string,BulkResult> }

export default function BulkProducts({items,refresh,onClear}:{items:AdminProduct[];refresh:()=>void;onClear:()=>void}) {
  const locked=useRef(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [review,setReview]=useState<Review>()
  const [allow,setAllow]=useState(false)
  const [progress,setProgress]=useState('')
  const selection=items.map(product=>product.slug+':'+product.revision).join(',')
  useEffect(()=>{setReview(undefined);setAllow(false)},[selection])

  async function run(work:()=>Promise<void>) {
    if(locked.current)return
    locked.current=true
    setBusy(true)
    setError('')
    try{await work()}
    catch(problem){setError(notice(problem))}
    finally{locked.current=false;setBusy(false)}
  }

  async function preview(label:string, entries:BulkEntry[], lines:ReviewLine[], allowEligible=false) {
    const reference=crypto.randomUUID()
    const packed=batches(entries,reference)
    if(packed.rejected.length)throw new Error('Oversized products. '+packed.rejected.join(', '))
    const messages:BulkResult['rows']=[]
    for(const [index,batch] of packed.result.entries()){
      const result=await requestBatch(batch,true)
      messages.push(...result.rows)
      setProgress('Checked batch '+(index+1)+' of '+packed.result.length+'.')
    }
    const eligible=new Set(messages.filter(row=>row.success).map(row=>row.slug))
    const clean=allowEligible ? entries.filter(entry=>eligible.has(bulkSlug(entry))) : eligible.size===entries.length ? entries : []
    const tasks=clean.length===entries.length?packed.result:batches(clean,reference).result
    if(clean.length!==entries.length) for(const task of tasks){
      const checked=await requestBatch(task,true)
      if(checked.rows.some(row=>!row.success))throw Error('Reload the selected products and review the changes again.')
    }
    setReview({ label, tasks, rows:lines, messages, applied:{} })
    setAllow(false)
    setProgress(clean.length+' approved for review · '+(entries.length-clean.length)+' held for correction.')
  }

  async function applyReview() {
    if(!allow||!review)return
    const pending={...review,applied:{...review.applied}}
    await run(async()=>{
      for (const [index,batch] of pending.tasks.entries()) {
        if(pending.applied[batch.operationId]?.applied)continue
        pending.applied[batch.operationId]=await requestBatch(batch,false)
        setReview({...pending})
        setProgress('Processed batch '+(index+1)+' of '+pending.tasks.length+'.')
      }
      refresh()
    })
  }

  async function readPrices(file:File) {
    await run(async()=>{
      const sheets=await readWorkbook(file)
      const sheet=sheets.find(page=>page.sheet==='Prices') ?? sheets[0]
      const lines=priceChangesFor(sheet.data,items)
      await preview('Apply reviewed prices',duplicateCell(lines),lines)
    })
  }

  const applied=Object.values(review?.applied ?? {}).flatMap(result=>result.rows)
  const reviewed=review?.messages.filter(row=>!row.success) ?? []
  const completed=review?.tasks.filter(task=>review.applied[task.operationId]?.applied).length ?? 0

  return <section className="admin-form-panel bulk-workflow" aria-label="Bulk product actions">
    <h3>Selected products · {items.length}</h3>
    <div className="admin-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void run(()=>excelDownload(
        'selected-catalogue.xlsx','Catalogue',columns,catalogueRows(items),
        ['Catalogue fields and prices for selected products. Opening stock is blank. Use the price template to update existing products.'],
      ))}>Export selected to Excel</button>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void run(()=>excelDownload(
        'price-update-template.xlsx','Prices',priceColumns,priceRows(items),
        ['Enter only changed prices in INR. Leave an input blank to keep the current price. Set Clear Sale Price to TRUE to remove a sale.',
          'Keep Product Code, SKU Code, Barcode and Revision unchanged. Load a fresh template if a product changes.'],
      ))}>Download price update template</button>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void run(()=>preview(
        'Publish reviewed products',cartesianStatus(items,'published'),[],true))}>Review bulk publication</button>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>void run(()=>preview(
        'Move reviewed products to draft',cartesianStatus(items,'draft'),[],true))}>Review move to draft</button>
      <button type="button" className="text-link" disabled={busy} onClick={onClear}>Clear selection</button>
    </div>
    <label>Upload price changes<input type="file" accept=".xlsx,.csv" disabled={busy}
      onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void readPrices(file)}} /></label>
    {error&&<p role="alert" className="admin-alert">{error}</p>}
    {progress&&<p role="status">{progress}</p>}
    {review && <div className="admin-form-panel">
      <h4>{review.label}</h4>
      <p>{review.tasks.reduce((sum,item)=>sum+item.entries.length,0)} eligible products · {reviewed.length} with issues · {completed}/{review.tasks.length} batches applied</p>
      {review.rows.slice(0,12).map((row,index)=><p key={index}>Row {row.row} · {row.sku} · {row.summary}</p>)}
      {reviewed.slice(0,12).map(row=><p className="admin-alert" key={row.slug}>{row.slug} · {row.message}</p>)}
      {applied.filter(row=>!row.success).slice(0,12).map(row=><p className="admin-alert" key={row.slug}>{row.slug} · {row.message}</p>)}
      <div className="admin-actions">
        <button className="text-link" type="button" onClick={()=>csvDownload('catalogue-change-review.csv',[
          ['Row','SKU or product','Review'],
          ...review.rows.map(row=>[row.row,row.sku,row.summary]),...review.messages.map(row=>['',row.slug,row.message]),
          ...applied.map(row=>['',row.slug,row.message]),
        ])}>Download review and results</button>
      </div>
      {review.tasks.length>completed&&<>
        <label className="admin-check"><input type="checkbox" checked={allow} disabled={busy} onChange={event=>setAllow(event.target.checked)} /> I approve these changes for the eligible products.</label>
        <button type="button" className="button primary" disabled={!allow||busy} onClick={()=>void applyReview()}>{review.label}</button>
      </>}
    </div>}
  </section>
}
