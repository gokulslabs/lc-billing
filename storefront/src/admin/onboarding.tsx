import { Photo } from './photo'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AdminProduct, Taxonomy } from '../../api/catalog/contracts'
import { bulkSlug, type BulkRow } from '../../api/catalog/bulk-contracts'
import { storefrontOrigin, phase1Request } from '../phase1-api'
import { notice, send } from './shared'
import { convertBoutiqueWorkbook, legacyGroups } from './legacy-workbook'
import { batches, columns, csvDownload, excelDownload, readWorkbook, validateDrafts, type Defaults, type Issue, type Sheet } from './workbook'
import { discardJob, entriesFor, fileSignature, forgetFile, loadFile, loadJob, photoMatcher, photoWarnings,
  requestBatch, saveFile, saveJob, uploadPhoto, type ImportJob, type PhotoEntry } from './onboarding-state'

type Location = { id:string; code:string; name:string; online:boolean }
type Setup = { categories:Taxonomy[]; collections:Taxonomy[]; locations:Location[] }
const initialDefaults = { care:'', dispatch:'', sizeGuide:'' }
const instructions = [
  'Paste real merchandise into Catalogue. The Examples sheet is for reference.',
  'Use one row per SKU and repeat the exact Product Code, Product Name and catalogue details for variants.',
  'Use existing Category Slug and Collection Slug values from Online Store. Keep product codes, SKU codes and barcodes in text format.',
  'Use INR and up to two decimals for prices. Leave Sale Price INR blank if there is no sale.',
  'Use one existing Billing barcode per SKU. Leave Opening On Hand blank or enter 1. Map extra pieces in Inventory.',
  'Use the selected stock location. The stock location code on the sheet can remain blank when the location is selected in Online Store.',
  'Name photos SAR001__01.jpg or KUR001-INDIGO-S__01.jpg. Use the numeric suffix for image order.',
  'New products are saved as drafts. Review products in Online Store before publishing.',
]

function PhotoPreview({job,photo}:{job:ImportJob;photo:PhotoEntry}) {
  const [url,setUrl] = useState('')
  useEffect(()=>{
    if (photo.image) return
    let alive = true
    let objectUrl = ''
    void loadFile(job,photo.id).then(file=>{
      if (alive && file) { objectUrl=URL.createObjectURL(file); setUrl(objectUrl) }
    }).catch(()=>{})
    return ()=>{alive=false;if(objectUrl)URL.revokeObjectURL(objectUrl)}
  },[job.reference,photo.id,photo.image])
  const source = photo.image?.replace('/full','/thumb') || url
  return source ? <Photo className="bulk-thumb" src={source} alt="" loading="lazy" decoding="async" /> : null
}

async function pauseableWait(ms: number, stopped: () => boolean) {
  const end = Date.now() + ms
  while (!stopped() && Date.now() < end) {
    await new Promise(resolve => window.setTimeout(resolve, Math.min(1000,Math.max(0,end-Date.now()))))
  }
}

export default function Onboarding({owner,refresh}:{owner:string;refresh:()=>void}) {
  const [setup,setSetup] = useState<Setup>()
  const [source,setSource] = useState('')
  const [sheets,setSheets] = useState<Sheet[]>([])
  const [defaults,setDefaults] = useState<Defaults>(initialDefaults)
  const [locationId,setLocation] = useState('')
  const [mapping,setMapping] = useState<Record<string,{category:string;collection:string}>>({})
  const [legacySize,setLegacySize] = useState('')
  const [legacyColor,setLegacyColor] = useState('')
  const [legacyCounts,setLegacyCounts] = useState(false)
  const [job,setJob] = useState<ImportJob>()
  const [issues,setIssues] = useState<Issue[]>([])
  const [photoPage,setPhotoPage] = useState(0)
  const [busy,setBusy] = useState(false)
  const [report,setReport] = useState('')
  const [confirmed,setConfirmed] = useState(false)
  const [error,setError] = useState('')
  const [importReady,setImportReady] = useState<Set<string>>()
  const stopped = useRef(false)
  const working = useRef(false)
  const alive = useRef(true)

  useEffect(()=>{
    alive.current=true
    const abort=new AbortController()
    Promise.all([
      phase1Request<Pick<Setup,'categories'|'collections'>>('/staff/catalog',{signal:abort.signal}),
      phase1Request<Pick<Setup,'locations'>>('/staff/catalog/locations',{signal:abort.signal}),
      loadJob(owner),
    ]).then(([taxonomy,locations,saved])=>{
      if (abort.signal.aborted) return
      setSetup({...taxonomy,...locations})
      if (saved) {
        setJob(saved)
        setLocation(saved.locationId)
        setSource(saved.source)
        setReport('Saved import loaded. Review its progress before continuing.')
      }
    }).catch(reason=>{if(!abort.signal.aborted)setError(notice(reason))})
    return ()=>{alive.current=false;stopped.current=true;abort.abort()}
  },[owner])

  const location=setup?.locations.find(item=>item.id===locationId)
  const legacy=sheets.some(sheet=>sheet.sheet.toLowerCase()==='products') && !sheets.some(sheet=>sheet.sheet==='Catalogue')
  const groups=useMemo(()=>legacy ? legacyGroups(sheets) : [],[sheets,legacy])
  const warnings=useMemo(()=>job ? photoWarnings(job):new Map<string,string>(),[job])
  const matched=useMemo(()=>{
    const photos=job?.photos.filter(photo=>photo.product && !warnings.has(photo.id)) ?? []
    return { count:photos.length, products:new Set(photos.map(photo=>photo.product)).size }
  },[job,warnings])
  const results=job?.tasks?.flatMap(task=>job.outcomes[task.operationId]?.rows ?? []) ?? []
  const tasksDone=job?.tasks?.filter(task=>job.outcomes[task.operationId]?.applied).length ?? 0
  const uploaded=job?.photos.filter(photo=>photo.image).length ?? 0
  const quantities=job?.drafts.flatMap(draft=>draft.quantities) ?? []

  async function run(work:()=>Promise<void>) {
    if (working.current) return
    working.current=true
    stopped.current=false
    setBusy(true)
    setError('')
    try { await work() }
    catch(reason){if(alive.current)setError(notice(reason))}
    finally {working.current=false;if(alive.current)setBusy(false)}
  }
  async function persist(value:ImportJob) {
    await saveJob(value)
    if (alive.current) setJob(value)
  }

  async function chooseWorkbook(file:File) {
    await run(async()=>{
      const loaded=await readWorkbook(file)
      if (!loaded.some(sheet=>sheet.sheet==='Catalogue') && loaded.some(sheet=>sheet.sheet.toLowerCase()==='products')) legacyGroups(loaded)
      setSheets(loaded)
      setSource(file.name)
      setIssues([])
      setReport('Workbook loaded. Review the product and stock settings.')
    })
  }

  async function validate() {
    if (!setup) return
    await run(async()=>{
      if (legacy) {
        if (!legacySize.trim() || !legacyColor.trim()) throw new Error('Choose a size and colour for the single-variant conversion.')
        if (legacyCounts && !location) throw new Error('Select the location for verified pieces.')
        const converted=convertBoutiqueWorkbook(sheets,mapping,legacySize.trim(),legacyColor.trim(),location?.code ?? '',legacyCounts)
        await excelDownload('lc-billing-converted.xlsx','Catalogue',columns,converted.data.slice(1),
          instructions,undefined)
        if(converted.notes.length) csvDownload('lc-billing-conversion-review.csv',[
          ['Source row','Product Code','Review'],...converted.notes.map(row=>[row.row,row.product,row.message]),
        ])
        setReport('Conversion downloaded. Review the identifiers and eligible quantities, then upload the converted workbook.')
        return
      }
      const sheet=sheets.find(item=>item.sheet==='Catalogue') ?? sheets[0]
      const review=validateDrafts(sheet.data,defaults,location?.code ?? '')
      const next:ImportJob={ owner,reference:crypto.randomUUID(),source,locationId,drafts:review.drafts,photos:[],outcomes:{} }
      const issues=[...review.issues]
      const categories=new Set(setup.categories.map(item=>item.slug))
      const collections=new Set(setup.collections.map(item=>item.slug))
      for (const draft of review.drafts) {
        if (!categories.has(draft.product.category)) issues.push({row:draft.row,column:'Category Slug',message:'Choose an existing category in Online Store.'})
        if (!collections.has(draft.product.collection)) issues.push({row:draft.row,column:'Collection Slug',message:'Choose an existing collection in Online Store.'})
      }
      let existing=0
      const bySlug=new Map(review.drafts.map(draft=>[draft.product.slug,draft]))
      if (!issues.length) for(let start=0;start<review.drafts.length;start+=25) {
        if(stopped.current || !alive.current)return
        const group=review.drafts.slice(start,start+25)
        const skus=group.flatMap(draft=>draft.product.skus)
        const found=await phase1Request<{items:AdminProduct[];variants:{slug:string;code:string;barcode:string}[]}>('/staff/catalog/lookup',send({
          slugs:group.map(draft=>draft.product.slug),codes:skus.map(sku=>sku.code),barcodes:skus.map(sku=>sku.barcode),
        }))
        existing+=found.items.length
        const match=new Set(found.items.map(item=>item.slug))
        for (const draft of group) if (match.has(draft.product.slug)) {
          issues.push({row:draft.row,column:'Product Code',message:'This product already exists. Use Products to review price or stock changes.'})
        }
        const codes=new Set(found.variants.map(sku=>sku.code))
        const barcodes=new Set(found.variants.map(sku=>sku.barcode))
        for (const draft of group) for(const sku of draft.product.skus) {
          const row=draft.skuRows[sku.code]
          if(codes.has(sku.code)) issues.push({row,column:'SKU Code',message:sku.code+' already exists.'})
          if(barcodes.has(sku.barcode)) issues.push({row,column:'Barcode',message:sku.barcode+' already exists.'})
        }
        setReport('Checked ' + Math.min(start+25,review.drafts.length) + ' of ' + review.drafts.length+' products.')
      }
      if (!issues.length) {
        const chunks=batches(entriesFor(next,false),next.reference)
        for (const slug of chunks.rejected) issues.push({row:bySlug.get(slug)?.row ?? 1,column:'Product Code',message:'This product exceeds the request size limit.'})
        for (const [index,batch] of chunks.result.entries()) {
          if(stopped.current || !alive.current)return
          const result=await requestBatch(batch,true)
          for (const row of result.rows) if(!row.success) {
            issues.push({row:bySlug.get(row.slug)?.row ?? 1,column:'Product Code',message:row.message})
          }
          setReport('Validated batch '+(index+1)+' of '+chunks.result.length+'.')
        }
      }
      if (stopped.current || !alive.current) return
      setIssues(issues)
      if (!issues.length) { await persist(next); setSheets([]) }
      setReport(review.drafts.length+' products · '+existing+' existing · '+(review.drafts.length-existing)+' potentially new · '+issues.length+' issues')
    })
  }

  async function addPhotos(files:File[]) {
    if(!job || job.tasks) return
    await run(async()=>{
      const next={...job,photos:[...job.photos]}
      const match=photoMatcher(job.drafts)
      const names=new Map(job.photos.map(photo=>[photo.name.toLowerCase(),photo]))
      const products=new Map(job.drafts.map(draft=>[draft.product.slug,draft.product.name]))
      for (const [index,file] of files.entries()) {
        if(stopped.current || !alive.current) break
        const previous=names.get(file.name.toLowerCase())
        const photo=match(file)
        if(!photo.mime || !file.size || file.size>8*1024*1024) {
          next.photos.push(photo)
          continue
        }
        if(previous && previous.signature && (!previous.image || previous.problem)) {
          const signature=await fileSignature(file)
          if(signature===previous.signature && !await loadFile(job,previous.id)) {
            await saveFile(job,previous.id,file)
            continue
          }
        }
        photo.signature=await fileSignature(file)
        photo.alt=(products.get(photo.product) ?? '').slice(0,120)
        await saveFile(job,photo.id,file)
        next.photos.push(photo)
        names.set(photo.name.toLowerCase(),photo)
        if (index % 25 === 24) { await persist({...next,photos:[...next.photos]}); setReport('Saved '+(index+1)+' of '+files.length+' selected files.') }
      }
      await persist(next)
      setReport('Photo matching is ready for review.')
    })
  }

  async function updatePhoto(photo:PhotoEntry,changes:Partial<PhotoEntry>) {
    if(!job || job.tasks) return
    await run(async()=>persist({...job,photos:job.photos.map(item=>item.id===photo.id ? {...item,...changes} : item)}))
  }

  async function uploadQueue(only?:string) {
    if(!job || job.tasks || warnings.size) return
    await run(async()=>{
      let current=job
      const queue=job.photos.filter(photo=>!photo.image && (!only || photo.id===only))
      let nextSend=0
      for (const photo of queue) {
        if(stopped.current || !alive.current)break
        await pauseableWait(nextSend-Date.now(),()=>stopped.current || !alive.current)
        if(stopped.current || !alive.current)break
        try {
          const file=await loadFile(job,photo.id)
          if(!file)throw new Error('Select the original file again to continue.')
          let result=await uploadPhoto(file,photo)
          if(result.wait) {
            setReport('Upload limit reached. Retrying when image uploads are available.')
            await pauseableWait(result.wait,()=>stopped.current || !alive.current)
            if(stopped.current || !alive.current)break
            result=await uploadPhoto(file,photo)
          }
          if(!result.image)throw new Error('Image upload is still limited. Retry after the wait.')
          current={...current,photos:current.photos.map(item=>item.id===photo.id ? {...item,image:result.image,problem:undefined} : item)}
          await persist(current)
          await forgetFile(job,photo.id)
          setReport(current.photos.filter(item=>item.image).length+' of '+current.photos.length+' photos uploaded.')
        } catch(reason) {
          current={...current,photos:current.photos.map(item=>item.id===photo.id ? {...item,problem:notice(reason)} : item)}
          await persist(current)
        }
        nextSend=Date.now()+3100
      }
    })
  }

  async function apply() {
    if(!job || (!job.tasks && (!confirmed || warnings.size || uploaded!==job.photos.length))) return
    await run(async()=>{
      let current=job
      if(!current.tasks){
        const {result,rejected}=batches(entriesFor(current,true),current.reference)
        if(rejected.length)throw new Error('These products exceed the request limit after attaching images. '+rejected.join(', '))
        for(const [index,batch] of result.entries()) {
          if(stopped.current || !alive.current)return
          const checked=await requestBatch(batch,true)
          const problems=checked.rows.filter(row=>!row.success)
          if(problems.length) {
            const rows=new Map(current.drafts.map(draft=>[draft.product.slug,draft.row]))
            setIssues(problems.map(row=>({row:rows.get(row.slug) ?? 1,column:'Product Code',message:row.message})))
            throw new Error('Some products changed during review. Check the correction report.')
          }
          setReport('Final validation '+(index+1)+' of '+result.length+' batches.')
        }
        if(stopped.current || !alive.current)return
        current={...current,tasks:result}
        await persist(current)
      }
      // Use the persisted request, including the exact operation IDs, after a lost response.
      for (const [index,task] of current.tasks!.entries()) {
        if(stopped.current || !alive.current)break
        if(current.outcomes[task.operationId]?.applied)continue
        const result=await requestBatch(task,false)
        current={...current,outcomes:{...current.outcomes,[task.operationId]:result}}
        await persist(current)
        setReport('Reviewed batch '+(index+1)+' of '+current.tasks!.length+'.')
      }
      refresh()
      if(!alive.current)return
      const all=current.tasks!.flatMap(task=>current.outcomes[task.operationId]?.applied ? task.entries : [])
      const ready=new Set<string>()
      const statusChecks=batches(all.filter(entry=>entry.action==='create' && entry.product.gallery.length).map(entry=>({action:'status',slug:bulkSlug(entry),revision:1,status:'published'})),
        current.reference).result
      // Newly created products start at revision one. A concurrent edit appears in the results as a review requirement.
      for (const check of statusChecks) {
        if(stopped.current || !alive.current)break
        const validation=await requestBatch(check,true)
        validation.rows.filter(row=>row.success).forEach(row=>ready.add(row.slug))
      }
      if (!stopped.current && alive.current) {
        setImportReady(ready)
        setReport(all.length+' drafts saved · '+ready.size+' pass publishing checks.')
      }
    })
  }

  const photoResults=()=>{
    const pending:BulkRow[]=job?.tasks?.flatMap(task=>job.outcomes[task.operationId]?[]:task.entries.map(entry=>({
      slug:bulkSlug(entry),success:false,message:'Pending. Resume this import to check the batch.',
    }))) ?? []
    csvDownload('catalogue-import-results.csv',[
      ['Product Code','Status','Message','Import reference'],
      ...[...results,...pending].map(row=>[row.slug,row.success?'Saved':'Unresolved',row.message,job?.reference ?? '']),
      ...job?.photos.filter(photo=>!photo.image).map(photo=>[photo.name,'Photo pending',photo.problem || warnings.get(photo.id) || 'Awaiting upload',job.reference]) ?? [],
    ])
  }

  return <section className="admin-form-panel bulk-workflow" aria-labelledby="bulk-onboarding">
    <h3 id="bulk-onboarding">Bulk product onboarding</h3>
    <p>Match one received Billing barcode per variant. Leave Opening On Hand blank or enter 1. No new stock will be received.</p>
    <div className="admin-actions">
      <a className="button secondary" href={storefrontOrigin+"/templates/ladies-collections-onboarding.xlsx"} download>Download Excel template</a>
      {busy && <button className="button secondary" type="button" onClick={()=>{stopped.current=true;setReport('Pausing after the current request.')}}>Pause</button>}
      {job && !busy && <button className="text-link" type="button" onClick={()=>void run(async()=>{
        if(!window.confirm('Clear the saved browser import? Products and stock that already committed will stay saved.'))return
        await discardJob(job)
        setJob(undefined)
        setConfirmed(false)
        setImportReady(undefined)
        setReport('')
        setIssues([])
      })}>Start a new workbook</button>}
    </div>
    {error&&<p role="alert" className="admin-alert">{error}</p>}
    {report&&<p role="status" className="admin-note">{report}</p>}
    {!job && <>
      <label>1. Choose an Excel or CSV workbook<input type="file" accept=".xlsx,.csv" disabled={busy}
        onChange={event=>{const file=event.currentTarget.files?.[0];if(file)void chooseWorkbook(file)}} /></label>
      {source && <p>{source}</p>}
      {sheets.length>0 && setup && <>
        <label>Opening stock location<select value={locationId} disabled={busy} onChange={event=>setLocation(event.target.value)}>
          <option value="">Use the counted shelf</option>
          {setup.locations.map(item=><option key={item.id} value={item.id}>{item.name} ({item.code}) {item.online?'· online':'· in-store only'}</option>)}
        </select></label>
        {legacy ? <fieldset disabled={busy}><legend>Map lc-billing groups</legend>
          <p>Review the names, prices and barcodes in the converted workbook. Only mapped piece products are included.</p>
          {groups.map(group=><div key={group} className="admin-form-grid">
            <label>{group} category<select value={mapping[group]?.category ?? ''} onChange={event=>setMapping({...mapping,[group]:{category:event.target.value,collection:mapping[group]?.collection ?? ''}})}>
              <option value="">Skip this group</option>{setup.categories.map(item=><option key={item.slug} value={item.slug}>{item.name}</option>)}
            </select></label>
            <label>{group} collection<select value={mapping[group]?.collection ?? ''} onChange={event=>setMapping({...mapping,[group]:{category:mapping[group]?.category ?? '',collection:event.target.value}})}>
              <option value="">Choose collection</option>{setup.collections.map(item=><option key={item.slug} value={item.slug}>{item.name}</option>)}
            </select></label>
          </div>)}
          <label>Size for this group of single-variant items<input value={legacySize} onChange={event=>setLegacySize(event.target.value)} /></label>
          <label>Colour for this group of single-variant items<input value={legacyColor} onChange={event=>setLegacyColor(event.target.value)} /></label>
          <label className="admin-check"><input type="checkbox" checked={legacyCounts} onChange={event=>setLegacyCounts(event.target.checked)} /> Include single-piece counts I have physically verified</label>
        </fieldset> : <fieldset disabled={busy}><legend>Optional defaults for blank cells</legend>
          <div className="admin-form-grid">
            {([['care','Care instructions'],['dispatch','Dispatch information'],['sizeGuide','Size guidance']] as const).map(([key,label])=>
              <label key={key}>{label}<input value={defaults[key]} maxLength={5000} onChange={event=>setDefaults({...defaults,[key]:event.target.value})} /></label>)}
          </div>
        </fieldset>}
        <button className="button primary" type="button" disabled={busy} onClick={()=>void validate()}>{legacy?'Download mapped workbook':'2. Validate workbook'}</button>
      </>}
    </>}
    {!!issues.length && <div role="alert">
      <h4>{issues.length} workbook issues</h4>
      <p>{new Set(issues.map(item=>item.row)).size} affected rows. {issues.filter(item=>/duplicate|already/i.test(item.message)).length} identifier or variant conflicts.</p>
      <ul>{issues.slice(0,12).map((item,index)=><li key={index}>Row {item.row} · {item.column} — {item.message}</li>)}</ul>
      <button type="button" className="text-link" onClick={()=>csvDownload('catalogue-corrections.csv',[
        ['Row','Column','Issue'],...issues.map(item=>[item.row,item.column,item.message]),
      ])}>Download correction report</button>
    </div>}
    {job && <>
      <p>{job.drafts.length} new products · {job.drafts.reduce((sum,item)=>sum+item.product.skus.length,0)} variants · {matched.count} matched photos · {job.drafts.length-matched.products} products still need a photo.</p>
      {!job.tasks && <>
        <div className="bulk-drop" onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();if(!busy)void addPhotos([...event.dataTransfer.files])}}>
          <label>3. Select or drop product photos<input type="file" multiple disabled={busy} accept=".jpg,.jpeg,.png,.webp"
            onChange={event=>{const files=[...event.currentTarget.files??[]];event.currentTarget.value='';if(files.length)void addPhotos(files)}} /></label>
          <p>Use names such as SAR001__01.jpg. SKU-based names assign photos to that colour. Order 1 is the first photo for its group.</p>
        </div>
        {job.photos.length>0&&<>
          <p>{uploaded}/{job.photos.length} uploaded · {warnings.size} matching issues</p>
          <div className="admin-actions">
            <button className="button secondary" type="button" disabled={busy||!!warnings.size||uploaded===job.photos.length} onClick={()=>void uploadQueue()}>Upload or resume photos</button>
            {!!warnings.size && <button className="text-link" type="button" onClick={()=>csvDownload('photo-matching-issues.csv',[
              ['Filename','Issue'],...job.photos.flatMap(photo=>warnings.has(photo.id)?[[photo.name,warnings.get(photo.id)!]]:[]),
            ])}>Download photo issues</button>}
          </div>
          <div className="bulk-photos">
          {job.photos.slice(photoPage*12,photoPage*12+12).map(photo=>{
            const draft=job.drafts.find(item=>item.product.slug===photo.product)
            return <div className="admin-form-panel" key={photo.id}>
              <PhotoPreview job={job} photo={photo} />
              <strong>{photo.name}</strong>
              {warnings.has(photo.id) ? <p className="admin-alert">{warnings.get(photo.id)}</p> : photo.problem && <p className="admin-alert">{photo.problem}</p>}
              <label>Product code<input key={photo.product} defaultValue={draft?.code ?? ''} list="bulk-product-codes" disabled={busy}
                onBlur={event=>{
                  const match=job.drafts.find(item=>item.code===event.target.value.trim().toUpperCase())
                  if(match?.product.slug!==photo.product)void updatePhoto(photo,{product:match?.product.slug??'',sku:'',alt:photo.alt||match?.product.name||''})
                }} /></label>
              <label>Variant colour<select disabled={busy||!draft} value={photo.sku} onChange={event=>void updatePhoto(photo,{sku:event.target.value})}>
                <option value="">All colours</option>
                {draft?.product.skus.map(sku=><option value={sku.code} key={sku.code}>{sku.color} · {sku.code}</option>)}
              </select></label>
              <div className="admin-form-grid">
                <label>Order<input key={photo.order} type="number" min={1} max={999} defaultValue={photo.order} disabled={busy}
                  onBlur={event=>{const order=Number(event.target.value);if(order!==photo.order)void updatePhoto(photo,{order})}} /></label>
                <label>Image description<input key={photo.alt} maxLength={120} defaultValue={photo.alt} disabled={busy}
                  onBlur={event=>{if(event.target.value!==photo.alt)void updatePhoto(photo,{alt:event.target.value})}} /></label>
              </div>
              <div className="admin-actions">
                {!photo.image && !warnings.has(photo.id) && <button className="text-link" disabled={busy} type="button" onClick={()=>void uploadQueue(photo.id)}>Upload this photo</button>}
                <button className="text-link" disabled={busy || !draft || photo.cover} type="button" onClick={()=>void run(async()=>{
                  await persist({...job,photos:job.photos.map(item=>item.product===photo.product
                    ? {...item,cover:item.id===photo.id} : item)})
                })}>{photo.cover?'Cover selected':'Set as cover'}</button>
                <button className="text-link" disabled={busy} type="button" onClick={()=>void run(async()=>{
                  await persist({...job,photos:job.photos.filter(item=>item.id!==photo.id)})
                  await forgetFile(job,photo.id)
                  setPhotoPage(page=>Math.min(page,Math.max(0,Math.ceil((job.photos.length-1)/12)-1)))
                })}>Remove</button>
              </div>
            </div>
          })}
          </div>
          <datalist id="bulk-product-codes">{job.drafts.map(draft=><option key={draft.code} value={draft.code}>{draft.product.name}</option>)}</datalist>
          <div className="admin-actions">
            <button type="button" className="text-link" disabled={!photoPage} onClick={()=>setPhotoPage(photoPage-1)}>Previous photos</button>
            <button type="button" className="text-link" disabled={(photoPage+1)*12>=job.photos.length} onClick={()=>setPhotoPage(photoPage+1)}>Next photos</button>
          </div>
        </>}
        <h4>4. Review physical labels</h4>
        <p>{quantities.length ? quantities.length+' counts at '+(location?.name ?? 'the chosen location')+' · '+quantities.reduce((sum,row)=>sum+row.counted,0)+' physical pieces.' : 'Only the listed Billing labels will be mapped.'}</p>
        <details><summary>Check product and barcode matches</summary>
          {job.drafts.map(draft=><div key={draft.product.slug}><strong>{draft.code} · {draft.product.name}</strong>
            {draft.product.skus.map(sku=><p key={sku.code}>{sku.code} · {sku.size} · {sku.color} · {sku.barcode}</p>)}
          </div>)}
        </details>
        {!!quantities.length && <button type="button" className="text-link" onClick={()=>csvDownload('opening-count-review.csv',[
          ['SKU Code','Counted quantity','Location'],...quantities.map(row=>[row.code,row.counted,location?.code ?? '']),
        ])}>Download stock review</button>}
        <label className="admin-check"><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={event=>setConfirmed(event.target.checked)} /> I reviewed the drafts, photos and physical opening counts.</label>
        <button className="button primary" type="button" disabled={busy||!confirmed||!!warnings.size||uploaded!==job.photos.length}
          onClick={()=>void apply()}>5. Import drafts</button>
      </>}
      {job.tasks && <>
        <progress max={job.tasks.length} value={tasksDone} aria-label="Committed catalogue batches"/>
        <p>{tasksDone}/{job.tasks.length} batches committed · {results.filter(row=>row.success).length} products saved · {results.filter(row=>!row.success).length} rejected or rolled back</p>
        {importReady && <p>{importReady.size} products pass publishing checks. Open Products to select and publish them.</p>}
        <button className="button secondary" type="button" disabled={busy||tasksDone===job.tasks.length} onClick={()=>void apply()}>Resume or retry batches</button>
        <button className="text-link" type="button" onClick={photoResults}>Download import results</button>
      </>}
    </>}
  </section>
}
