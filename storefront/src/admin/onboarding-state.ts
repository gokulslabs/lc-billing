import {apiRequest} from '../phase1-api'
import type { BulkBatch, BulkResult } from '../../api/catalog/bulk-contracts'
import type { Draft } from './workbook'
import { ApiError, phase1Request } from '../phase1-api'
import { send } from './shared'

export type PhotoEntry = {
  id: string; name: string; bytes: number; modified: number; mime: string; order: number
  product: string; sku: string; alt: string; problem?: string; image?: string; signature?: string; cover?: boolean
}
export type ImportJob = {
  reference: string; owner: string; source: string; locationId: string
  drafts: Draft[]; photos: PhotoEntry[]; tasks?: BulkBatch[]; outcomes: Record<string,BulkResult>
}

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('lc-atelier-onboarding', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('jobs')
      request.result.createObjectStore('photos')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function storage<T>(store: 'jobs'|'photos', mode: IDBTransactionMode,
  run: (object: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store,mode)
      const result = run(transaction.objectStore(store))
      transaction.oncomplete = () => resolve(result.result)
      transaction.onabort = transaction.onerror = () => reject(transaction.error || result.error)
    })
  } finally { db.close() }
}

export const loadJob = (owner: string) => storage<ImportJob|undefined>('jobs','readonly',store => store.get(owner))
export const saveJob = (job: ImportJob) => storage('jobs','readwrite',store => store.put(job,job.owner))
export const loadFile = (job: ImportJob, id: string) => storage<File|undefined>('photos','readonly',store => store.get(job.reference + ':' + id))
export const saveFile = (job: ImportJob, id: string, file: File) => storage('photos','readwrite',store => store.put(file,job.reference + ':' + id))
export const forgetFile = (job: ImportJob, id: string) => storage('photos','readwrite',store => store.delete(job.reference + ':' + id))
export async function discardJob(job: ImportJob) {
  await storage('photos','readwrite',store => store.delete(IDBKeyRange.bound(job.reference + ':',job.reference + ':\uffff')))
  await storage('jobs','readwrite',store => store.delete(job.owner))
}

export async function requestBatch(batch: BulkBatch, dryRun: boolean) {
  try {
    return await phase1Request<BulkResult>('/staff/catalog/batches',{...send({ ...batch, dryRun }), signal:AbortSignal.timeout(90000)})
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && Array.isArray(error.payload?.rows)) {
      return error.payload as BulkResult
    }
    throw error
  }
}

export async function uploadPhoto(file: File, photo: PhotoEntry) {
  const response = await apiRequest('/api/v1/staff/media', {
    method:'POST', credentials:'same-origin', cache:'no-store',
    headers:{ 'Content-Type':photo.mime, 'Idempotency-Key':photo.id }, body:file, signal:AbortSignal.timeout(90000),
  })
  if (response.status === 429) {
    const after = response.headers.get('Retry-After')
    const seconds = after && /^\d+$/.test(after) ? Number(after) : 60
    return { wait:Math.max(1,seconds) * 1000, image:undefined }
  }
  const result = await response.json().catch(()=>null)
  if (!response.ok) throw new ApiError(response.status,result?.message || 'Upload failed. Try this photo again.')
  return { wait:0, image:result.image as string }
}

export async function fileSignature(file: File) {
  const bytes = await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
  return Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join('')
}

export const photoMime: Record<string,string> = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp' }

export function photoMatcher(drafts: Draft[]) {
  const identifiers = new Map<string, {product:string;sku:string}[]>()
  const add = (key: string, product: string, sku: string) => {
    const candidates = identifiers.get(key) ?? []
    candidates.push({product,sku})
    identifiers.set(key,candidates)
  }
  for (const draft of drafts) {
    add(draft.code,draft.product.slug,'')
    draft.product.skus.forEach(sku=>add(sku.code,draft.product.slug,sku.code))
  }
  return (file:File):PhotoEntry => {
    const match = /^([A-Z0-9][A-Z0-9-]{1,63})__(\d{1,3})\.(JPE?G|PNG|WEBP)$/i.exec(file.name)
    const extension = file.name.split('.').at(-1)?.toLowerCase() || ''
    const mime = photoMime[extension] ?? ''
    const choices = match ? identifiers.get(match[1].toUpperCase()) ?? [] : []
    const order = match ? Number(match[2]) : 1
    const product = choices.length === 1 ? choices[0].product : ''
    const sku = choices.length === 1 ? choices[0].sku : ''
    const problem = !mime || file.size === 0 || file.size > 8 * 1024 * 1024 ? 'Use JPEG, PNG or WebP up to 8 MiB.'
      : choices.length > 1 ? 'Code matches several product or SKU entries. Assign this photo manually.'
      : !choices.length ? 'No matching product or SKU. Assign this photo manually.'
      : undefined
    return { id:crypto.randomUUID(),name:file.name,bytes:file.size,modified:file.lastModified,
      mime,product,sku,order,alt:'',problem }
  }
}

export function photoWarnings(job: ImportJob) {
  const messages = new Map<string,string>()
  const drafts = new Map(job.drafts.map(draft=>[draft.product.slug,draft]))
  const files = new Map<string,PhotoEntry>()
  const positions = new Map<string,PhotoEntry>()
  const galleries = new Map<string,number>()
  for (const photo of job.photos) {
    const draft = drafts.get(photo.product)
    if (!draft || !photo.mime || photo.bytes > 8*1024*1024 || !photo.bytes) {
      messages.set(photo.id,photo.problem || 'Assign a supported photo to a product.')
    }
    const variant = draft?.product.skus.find(sku=>sku.code===photo.sku)
    if (photo.sku && !variant) messages.set(photo.id,'Choose a SKU belonging to the product.')
    if (!photo.alt.trim() || photo.alt.length > 120 || /[\r\n]/.test(photo.alt)) {
      messages.set(photo.id,messages.get(photo.id) || 'Provide an image description of 1–120 characters.')
    }
    if (!Number.isInteger(photo.order) || photo.order < 1 || photo.order > 999) messages.set(photo.id,'Use an order between 1 and 999.')
    const filename = photo.name.toLowerCase()
    const duplicate = files.get(filename)
    if (duplicate) {
      messages.set(duplicate.id,'Duplicate filename.')
      messages.set(photo.id,'Duplicate filename.')
    } else files.set(filename,photo)
    if (!draft) continue
    const position = JSON.stringify([photo.product,variant?.color ?? null,photo.order])
    const taken = positions.get(position)
    if (taken) {
      messages.set(taken.id,'Two photos have this position for the same colour.')
      messages.set(photo.id,'Two photos have this position for the same colour.')
    } else positions.set(position,photo)
    const count = (galleries.get(photo.product) ?? 0) + 1
    galleries.set(photo.product,count)
    if (count > 20) messages.set(photo.id,'Each product can have up to 20 photos.')
  }
  return messages
}

export function entriesFor(job: ImportJob, attachPhotos: boolean) {
  const gallery = new Map<string,PhotoEntry[]>()
  if (attachPhotos) for (const photo of job.photos) {
    const group = gallery.get(photo.product) ?? []
    group.push(photo)
    gallery.set(photo.product,group)
  }
  return job.drafts.map<BulkBatch['entries'][number]>(draft=>({
    action:'create', product:{
      ...draft.product, gallery:(gallery.get(draft.product.slug) ?? []).sort((a,b)=>Number(!!b.cover)-Number(!!a.cover)||a.order-b.order).map(photo=>({
        image:photo.image!, alt:photo.alt.trim(), color:draft.product.skus.find(sku=>sku.code===photo.sku)?.color ?? null,
      })),
    },
    ...(job.locationId ? {locationId:job.locationId} : {}),
    opening:draft.quantities.map(row=>({ code:row.code,counted:row.counted,operationId:crypto.randomUUID() })),
  }))
}
