import { describe, expect, it } from 'vitest'
import { strToU8, zipSync, unzipSync, strFromU8 } from 'fflate'
import writeXlsx from 'write-excel-file/node'
import { batches, columns, moneyPaise, readWorkbook, validateDrafts } from './workbook.js'
import { convertBoutiqueWorkbook } from './legacy-workbook.js'

const defaults = { care:'', dispatch:'', sizeGuide:'' }
const variant=(index:number)=>[
  'SAR-'+index,'Silk '+index,'','sarees','sarees','','','','','','SKU-'+index,
  String(index).padStart(13,'0'),'Red','#991233','Free','1499.10','','0','ONLINE','','TRUE',
]

describe('Atelier worksheets',()=>{
  it('parses workbook values, preserves leading zeros and keeps zero counts and exact paise',async()=>{
    const data=[[...columns],variant(10)]
    const xlsx=await writeXlsx(data.map(row=>row.map(value=>({value,type:String}))),{sheet:'Catalogue'}).toArrayBuffer()
    const [sheet]=await readWorkbook(new File([xlsx],'sample.xlsx'))
    const {drafts,issues}=validateDrafts(sheet.data,defaults,'ONLINE')
    expect(issues).toEqual([])
    expect(drafts[0].product.skus[0]).toMatchObject({barcode:'0000000000010',pricePaise:149910})
    expect(drafts[0].quantities[0].counted).toBe(0)
    expect(moneyPaise('0.29')).toBe(29)
    expect(moneyPaise('4.999')).toBeUndefined()
    expect(moneyPaise('21474836.48')).toBeUndefined()
    const blankCount=variant(11)
    blankCount[17]=''
    const noLocation=validateDrafts([[...columns],blankCount],defaults,'')
    expect(noLocation.issues).toHaveLength(0)
    expect(noLocation.drafts[0].quantities).toEqual([])

  })

  it('reports physical row numbers, conflicting fields, duplicate identifiers and invalid prices',()=>{
    const duplicate=variant(10)
    duplicate[1]='Changed'
    duplicate[16]='1500.00'
    const review=validateDrafts([[...columns],variant(10),[],duplicate],defaults,'ONLINE')
    expect(review.issues.filter(issue=>issue.row===4).map(issue=>issue.column)).toEqual(
      expect.arrayContaining(['SKU Code','Barcode','Product Name','Sale Price INR','Size']))
  })

  it('groups products and splits bounded requests by count and UTF-8 length',()=>{
    const entries=validateDrafts([[...columns],...Array.from({length:55},(_,i)=>variant(i+1))],defaults,'ONLINE').drafts
      .map(draft=>({action:'create' as const,product:draft.product,opening:[]}))
    const group=batches(entries,crypto.randomUUID())
    expect(group.result.map(batch=>batch.entries.length)).toEqual([50,5])
    const full=entries.map(entry=>({...entry,product:{...entry.product,
      description:'அ'.repeat(5000),fabric:'அ'.repeat(5000),care:'அ'.repeat(5000),dispatch:'அ'.repeat(5000),sizeGuide:'அ'.repeat(5000),
    }}))
    const bytes=batches(full,crypto.randomUUID())
    expect(bytes.result.length).toBe(3)
    expect(bytes.result.every(batch=>new TextEncoder().encode(JSON.stringify(batch)).length<=2097152)).toBe(true)
    expect(batches([{...entries[0],product:{...entries[0].product,description:'அ'.repeat(750000)}}],crypto.randomUUID()).rejected)
      .toEqual([entries[0].product.slug])
  })

  it('rejects formulas, malformed CSV and excessive workbook expansion',async()=>{
    const plain=await writeXlsx([[{value:'Sample'}]],{sheet:'Catalogue'}).toArrayBuffer()
    const files=unzipSync(new Uint8Array(plain))
    const sheet=Object.keys(files).find(name=>/^xl\/worksheets\//.test(name))!
    files[sheet]=strToU8(strFromU8(files[sheet]).replace('</c>','<f>1+1</f></c>'))
    await expect(readWorkbook(new File([zipSync(files)],'formula.xlsx'))).rejects.toThrow(/formulas/)
    await expect(readWorkbook(new File(['a,b\n"no end'],'bad.csv'))).rejects.toThrow(/quoted/)
    await expect(readWorkbook(new File([zipSync({'xl/workbook.xml':new Uint8Array(49*1024*1024)})],'large.xlsx')))
      .rejects.toThrow(/too large/)
  })

  it('only imports explicitly approved single-piece legacy counts and flags ambiguous lots',()=>{
    const sheets=[
      {sheet:'Products',data:[['Code','Group','Name','Unit','Price'],['SAR001','Silk','Silk saree','NO','1499.00'],
        ['SAR002','Silk','Second saree','NO','1500'],['LOT001','Silk','Fabric','MT','150']]},
      {sheet:'Stock',data:[['Inventory no.','Code','Unit','Quantity','Status'],['0001','SAR001','NO','1','Available'],
        ['0002','SAR002','NO','4','Available'],['0003','LOT001','MT','1','Available']]},
    ]
    const mapping={Silk:{category:'sarees',collection:'sarees'}}
    const draft=convertBoutiqueWorkbook(sheets,mapping,'Free','Red','ONLINE',false)
    expect(draft.data[1][17]).toBe('')
    const counted=convertBoutiqueWorkbook(sheets,mapping,'Free','Red','ONLINE',true)
    expect(counted.data[1][11]).toBe('0001')
    expect(counted.data[1][17]).toBe('1')
    expect(counted.data[2][11]).toBe('')
    expect(counted.notes).toHaveLength(2)
  })
})


it('reads and validates a real 10,000-product XLSX without splitting SKU groups',async()=>{
  const source=[[...columns],...Array.from({length:10000},(_,index)=>variant(index+1))]
  const xlsx=await writeXlsx(source.map(row=>row.map(value=>({value,type:String}))),{sheet:'Catalogue'}).toArrayBuffer()
  const initial=process.memoryUsage()
  const start=performance.now()
  const [sheet]=await readWorkbook(new File([xlsx],'scale.xlsx'))
  const parsed=performance.now()
  const checked=validateDrafts(sheet.data,defaults,'ONLINE')
  const validated=performance.now()
  const end=process.memoryUsage()
  expect(checked.issues).toEqual([])
  expect(checked.drafts).toHaveLength(10000)
  expect(checked.drafts.at(-1)?.product.skus[0].barcode).toBe('0000000010000')
  console.log(JSON.stringify({
    products:10000,compressedBytes:xlsx.byteLength,readMs:Math.round(parsed-start),validateMs:Math.round(validated-parsed),
    rssBeforeMiB:Math.round(initial.rss/1048576),rssAfterMiB:Math.round(end.rss/1048576),
    heapBeforeMiB:Math.round(initial.heapUsed/1048576),heapAfterMiB:Math.round(end.heapUsed/1048576),
  }))
},20000)
