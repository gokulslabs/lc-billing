import { useEffect, useState, type FormEvent } from 'react'
import type { OrderSummary } from '../../api/orders/contracts'
import { OrderDetails, dateLabel, feedback, inr, jsonPost, statusLabel, type OrderPage, type StaffOrder } from '../orders'
import { OrderFulfillment } from './fulfillment'
import { OrderFinance } from './finance'
import { phase1Request } from '../phase1-api'

export function OrdersDesk({ canManageFinance }: { canManageFinance: boolean }) {
  const [filter, setFilter] = useState<OrderSummary['status'] | ''>('')
  const [page, setPage] = useState<OrderPage>()
  const [order, setOrder] = useState<StaffOrder>()
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [reason, setReason] = useState('')
  const [hasDispatch, setHasDispatch] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const query = filter ? '?' + new URLSearchParams({ status: filter }) : ''
    void phase1Request<OrderPage>('/staff/orders' + query, { signal: controller.signal }).then(setPage)
      .catch(error => { if (!controller.signal.aborted) setProblem(feedback(error)) })
    return () => controller.abort()
  }, [filter, revision])

  async function open(reference: string) {
    setProblem('')
    setReason('')
    setBusy(true)
    try { setOrder(await phase1Request<StaffOrder>('/staff/orders/' + reference)) }
    catch (error) { setProblem(feedback(error)) }
    finally { setBusy(false) }
  }

  async function loadMore() {
    if (!page?.next) return
    const query = new URLSearchParams(page.next)
    if (filter) query.set('status', filter)
    setBusy(true)
    try {
      const more = await phase1Request<OrderPage>('/staff/orders?' + query)
      setPage({ items: [...page.items, ...more.items], next: more.next })
    } catch (error) { setProblem(feedback(error)) }
    finally { setBusy(false) }
  }

  async function change(action: 'confirm' | 'process' | 'cancel', event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!order || busy) return
    setBusy(true)
    setProblem('')
    try {
      setOrder(await phase1Request<StaffOrder>('/staff/orders/' + order.reference + '/transition',
        jsonPost({ action, ...(action === 'cancel' ? { reason } : {}) })))
      setReason('')
      setRevision(value => value + 1)
    } catch (error) {
      setProblem(feedback(error))
      try { setOrder(await phase1Request<StaffOrder>('/staff/orders/' + order.reference)) } catch { /* Keep the error visible. */ }
      setRevision(value => value + 1)
    } finally { setBusy(false) }
  }
  const openOrder = order && ['pending_confirmation', 'confirmed', 'processing'].includes(order.status)
  return <>
    <div className="admin-section-title"><div><h2>Orders</h2><p>Review client requests and manage reserved and allocated stock.</p></div>
      <button className="text-link" type="button" disabled={busy} onClick={() => order ? void open(order.reference) : setRevision(value => value + 1)}>Refresh orders</button></div>
    {problem && <p className="admin-alert" role="alert">{problem}</p>}
    {order ? <>
      <button className="text-link" type="button" onClick={() => { setOrder(undefined); setHasDispatch(false); setPage(undefined); setProblem(''); setRevision(value => value + 1) }}>Back to orders</button>
      <h3>{order.reference}</h3>
      <OrderDetails order={order} staff />
      {order.status === 'pending_confirmation' && <button className="button primary" type="button" disabled={busy} onClick={() => void change('confirm')}>Confirm order</button>}
      {order.status === 'confirmed' && <button className="button primary" type="button" disabled={busy} onClick={() => void change('process')}>Start processing</button>}
      {openOrder && !hasDispatch && order.inventoryState !== 'fulfilled' && <form className="admin-form-panel" onSubmit={event => void change('cancel', event)}>
        {order.finance.netPaise > 0 && <p>Cancellation releases stock. The retained {inr(order.finance.netPaise)} becomes a refund due until it is refunded or corrected.</p>}
        <label>Cancellation reason<input value={reason} onChange={event => setReason(event.target.value)} required minLength={3} maxLength={300} /></label>
        <button className="button secondary" type="submit" disabled={busy}>Cancel order</button>
      </form>}
      <OrderFulfillment key={'fulfillment-' + order.reference} reference={order.reference} orderStatus={order.status}
        onDispatch={setHasDispatch} onChange={async () => { await open(order.reference); setRevision(value => value + 1) }} />
      {canManageFinance && <OrderFinance key={'finance-' + order.reference} order={order} onChange={async () => {
        await open(order.reference); setRevision(value => value + 1)
      }} />}
    </> : <>
      <form className="admin-actions" onSubmit={e=>{e.preventDefault();void open(String(new FormData(e.currentTarget).get('reference')).trim().toUpperCase())}}>
        <label>Order reference<input name="reference" placeholder="LC-…" required/></label>
        <button className="button secondary" disabled={busy}>Find order</button>
      </form>
      <label className="admin-search">Order status<select value={filter} disabled={busy} onChange={event => {
        setPage(undefined); setFilter(event.target.value as typeof filter)
      }}><option value="">All statuses</option>
        {Object.entries(statusLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {page && (page.items.length ? <div className="admin-list">{page.items.map(item =>
        <button className="admin-list-row" type="button" key={item.reference} disabled={busy} onClick={() => void open(item.reference)}>
          <span><strong>{item.reference}</strong><small>{dateLabel(item.createdAt)} · {inr(item.totals.totalPaise)}</small></span>
          <span className="admin-state">{statusLabel[item.status]}</span>
        </button>)}</div> : <p>No orders match this status.</p>)}
      {!page && !problem && <p role="status">Loading orders…</p>}
      {page?.next && <button className="button secondary" type="button" disabled={busy} onClick={() => void loadMore()}>Load more orders</button>}
    </>}
  </>
}
