import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { fromApi, type Product } from './catalog'
import type { PublicProduct } from '../api/catalog/contracts'
import { phase1Enabled, phase1Request } from './phase1-api'

type Card = Omit<PublicProduct, 'care' | 'dispatch' | 'sizeChart' | 'sizeGuide'>
type Page = { items: Product[]; next: string | null; total?: number }

export async function readListing(query: string, signal?: AbortSignal): Promise<Page> {
  const result = await phase1Request<{items: Card[]; next: string|null; total?: number}>(
    '/products?view=listing&' + query, { signal })
  return { ...result, items: result.items.filter(row => row.skus.length)
    .map(row => fromApi({ ...row, care: '', dispatch: '', sizeGuide: '', sizeChart: [] })) }
}

// Resolve saved and curated slugs independently of the current browse page.
export async function selectedProducts(ids: string[], signal?: AbortSignal) {
  const rows: Product[] = []
  for (let i = 0; i < ids.length; i += 32) {
    const params = new URLSearchParams()
    ids.slice(i,i+32).forEach(id => params.append('include',id))
    rows.push(...(await readListing(params.toString(),signal)).items)
  }
  return rows
}

export function useSelected(ids: string[], fallback: Product[], revision: number) {
  const key = phase1Enabled ? [...new Set(ids)].join(',') : ''
  const [result,setResult] = useState<{key:string; items:Product[]; failed?:boolean}>()
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    selectedProducts(key.split(','),controller.signal).then(items => {
      if (!controller.signal.aborted) setResult({key,items})
    }).catch(() => {
      if (!controller.signal.aborted) setResult({key,items:[],failed:true})
    })
    return () => controller.abort()
  }, [key,revision])
  const current = key && result?.key === key ? result : undefined
  return { items: current?.items ?? (key ? [] : fallback), loading: !!key && !current, failed: current?.failed }
}

type WindowPage = Page & { time: number }
const recent = new Map<string, WindowPage>()
const positions = new Map<string, number>()
function remember<T>(map: Map<string,T>, key: string, value:T) {
  map.delete(key)
  map.set(key,value)
  if (map.size > 6) map.delete(map.keys().next().value!)
}

export function useListing(query: string, revision: number, historyKey?: string) {
  const key = revision + ':' + query
  const [state, setState] = useState<{key:string; page?:WindowPage; busy?:boolean; failed?:boolean}>({key})
  const active = useRef<AbortController | null>(null)
  const current = state.key === key ? state : undefined
  const page = current?.page

  async function load(cursor = '', append?: WindowPage) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setState({key,page:append,busy:true})
    try {
      const params = new URLSearchParams(query)
      if (cursor) params.set('cursor',cursor)
      const result = await readListing(params.toString(),controller.signal)
      if (controller.signal.aborted) return
      const seen = new Set(append?.items.map(item => item.id))
      const items = [...(append?.items ?? []), ...result.items.filter(item=>!seen.has(item.id))]
      const nextPage = { ...result, items,
        total: append?.total ?? result.total, time: append?.time ?? Date.now() }
      remember(recent,key,nextPage)
      setState({key,page:nextPage})
    } catch {
      if (!controller.signal.aborted) setState({key,page:append,failed:true})
    } finally {
      if (active.current === controller) active.current=null
    }
  }

  useEffect(() => {
    if (!phase1Enabled || !query) return
    const cached = recent.get(key)
    if (cached && Date.now()-cached.time < 30000) setState({key,page:cached})
    else void load()
    return () => { active.current?.abort(); active.current=null }
  },[key])

  // Restore only the same history entry, after the grid has its real height.
  useLayoutEffect(() => {
    if (!historyKey || !page) return
    const y = positions.get(historyKey)
    if (y !== undefined) {
      positions.delete(historyKey)
      window.scrollTo({ top:y, behavior:'instant' })
    } else window.scrollTo({top:0,behavior:'instant'})
    return () => remember(positions,historyKey,window.scrollY)
  },[historyKey,!!page])

  return {page, busy:current?.busy, failed:current?.failed, retry:()=>void load(page?.next ?? '',page),
    more:()=>{ if (page?.next) void load(page.next,page) } }
}
