import { LinkedLabels,Review } from './shelf'
import { useEffect, useState } from 'react'
import { phase1Request } from '../phase1-api'
import { notice, type StaffUser } from './shared'

type Inventory = {
  next: string | null
  skus: { id: string; code: string; barcode: string | null; lowStockThreshold: number; active: boolean }[]
  locations: { id: string; name: string; code: string; online: boolean }[]
  balances: { skuId: string; locationId: string; onHand: number; reserved: number; allocated: number }[]
}
type Movement = {
  id: string; kind: 'adjustment' | 'receipt' | 'reconciliation' | 'dispatch' | 'return'; actorId: string; delta: number; before: number; after: number; reason: string; createdAt: string
}
export function StockDesk({ user }: { user: StaffUser }) {
  const [inventory, setInventory] = useState<Inventory>()
  const [movements, setMovements] = useState<Movement[]>()
  const [sku, setSku] = useState('')
  const [location, setLocation] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [cursors, setCursors] = useState([''])
  const [refresh, setRefresh] = useState(0)
  const skuId = sku || inventory?.skus[0]?.id
  const locationId = location || inventory?.locations[0]?.id
  const skuInfo = inventory?.skus.find(item => item.id === skuId)
  const balance = inventory?.balances.find(row => row.skuId === skuId && row.locationId === locationId)
  const quantity = balance?.onHand ?? 0
  const available = quantity - (balance?.reserved ?? 0) - (balance?.allocated ?? 0)

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ search })
    const after = cursors.at(-1)
    if (after) params.set('after', after)
    phase1Request<Inventory>('/staff/inventory?' + params, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) {
        setInventory(data)
        setSku(current => data.skus.some(row => row.id === current) ? current : '')
      } })
      .catch(error => { if (!controller.signal.aborted) setError(notice(error)) })
    return () => controller.abort()
  }, [refresh, search, cursors])

  useEffect(() => {
    if (!skuId || !locationId) return
    const controller = new AbortController()
    const query = new URLSearchParams({ skuId, locationId })
    phase1Request<{ items: Movement[] }>('/staff/inventory/movements?' + query, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setMovements(data.items) })
      .catch(error => { if (!controller.signal.aborted) setError(notice(error)) })
    return () => controller.abort()
  }, [skuId, locationId, refresh])

  return <>
    <div className="admin-section-title"><div><h2>Inventory</h2><p>Availability comes from mapped Billing pieces. Receive new stock in Billing.</p></div></div>
    {error && <p role="alert">{error}</p>}
    <button className="text-link" type="button"  onClick={() => {
      setError('')
      setRefresh(value => value + 1)
    }}>Refresh stock</button>
    {inventory && <>
      <form className="admin-actions" onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setCursors(['']) }}>
        <label className="admin-search">Find SKU or barcode<input maxLength={100} value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="button secondary"  type="submit">Search inventory</button>
      </form>
      <div className="admin-actions">
        {cursors.length > 1 && <button type="button"  className="text-link" onClick={() => setCursors(values => values.slice(0, -1))}>Previous SKUs</button>}
        {inventory.next && <button type="button"  className="text-link" onClick={() => setCursors(values => [...values, inventory.next!])}>Next SKUs</button>}
      </div>
      {!inventory.skus.length && <p>No mapped variants found. List a Billing product in Products first.</p>}
      <div className="staff-fields admin-form-grid">
        <label>SKU<select aria-label="SKU" value={skuId ?? ''}  onChange={event => {
          setMovements(undefined)
          setSku(event.target.value)
        }}>
          {inventory.skus.map(item => <option key={item.id} value={item.id}>{item.code}{item.active ? '' : ' (inactive)'}</option>)}
        </select></label>
        <label>Stock location<select aria-label="Stock location" value={locationId ?? ''}  onChange={event => {
          setMovements(undefined)
          setLocation(event.target.value)
        }}>
          {inventory.locations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
      </div>
      {skuId && locationId && <>
        <p aria-live="polite">On hand: <strong>{quantity}</strong></p>
        <p>Available: {available} · Reserved: {balance?.reserved ?? 0} · Allocated: {balance?.allocated ?? 0}</p>
        {skuInfo?.active && available <= skuInfo.lowStockThreshold && <p className="admin-alert">{available === 0 ? 'Out of stock' : 'Low stock'}</p>}
        <LinkedLabels key={skuId} sku={skuId} canEdit={user.role==='admin'} updated={()=>setRefresh(v=>v+1)}/>
        <h2>Recent movements</h2>
        {movements?.length ? <ul className="staff-movements">{movements.map(row => <li key={row.id}>
          <strong>{row.delta > 0 ? '+' : ''}{row.delta} · {row.before} → {row.after}</strong>
          <span>{row.kind} · {row.reason}</span>
          <small>{new Date(row.createdAt).toLocaleString('en-IN')} · {row.actorId}</small>
        </li>)}</ul> : <p>{movements ? 'No movements for this location.' : 'Loading movement history…'}</p>}
      </>}
    </>}
  {user.role==='admin' && <Review key={refresh}/>}
  </>
}
