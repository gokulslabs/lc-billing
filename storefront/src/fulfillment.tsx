import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { FulfillmentView, RequestCommand } from '../api/fulfillment/contracts'
import { ApiError, phase1Request } from './phase1-api'

export const shipmentLabels = { draft: 'Ready to pick', dispatched: 'On the way', delivered: 'Delivered', failed: 'Delivery failed',
  returning: 'Returning to the atelier', returned: 'Returned to the atelier', cancelled: 'Shipment cancelled' }
export const requestLabels = { cancellation: 'Cancellation', return: 'Return', exchange: 'Exchange', rto: 'Return to origin' }
export const requestStatus = { requested: 'Awaiting review', approved: 'Approved', received: 'Received for inspection', inspected: 'Inspection complete', rejected: 'Declined' }
const events: Record<string, string> = { create_shipment: 'Shipment prepared', edit_shipment: 'Courier details updated', dispatch: 'Dispatched',
  deliver: 'Delivered', fail: 'Delivery failed', retry_delivery: 'Delivery retried', start_rto: 'Return to origin started', receive_rto: 'Parcel received by the atelier',
  cancel_shipment: 'Shipment cancelled', request_case: 'Aftercare requested', approve_case: 'Request approved', reject_case: 'Request declined',
  close_case: 'Request closed', receive_case: 'Returned pieces received', inspect_case: 'Returned pieces inspected' }
const date = (value: string) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const message = (error: unknown) => error instanceof Error ? error.message : 'Unable to open fulfillment. Try again.'
export const postJson = (payload: object): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })

type Operation = { operationId: string }
export function useFulfillment<T extends Operation>(path: string, mutation: string, credentials?: { reference: string; code: string }, changed?: () => Promise<void>, orderStatus?: string) {
  const [view, setView] = useState<FulfillmentView>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [pending, setPending] = useState<T>()
  const locked = useRef(false)
  const code = credentials?.code
  const reference = credentials?.reference
  useEffect(() => {
    const controller = new AbortController()
    const init = code && reference ? postJson({ code, reference }) : undefined
    void phase1Request<FulfillmentView>(path, { ...init, signal: controller.signal }).then(setView).catch(reason => {
      if (!controller.signal.aborted) setError(message(reason))
    })
    return () => controller.abort()
  }, [path, code, reference, refresh, orderStatus])
  async function send(command: T) {
    if (locked.current || (pending && command.operationId !== pending.operationId)) return false
    locked.current = true
    setPending(command)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await phase1Request(mutation, postJson(credentials ? { ...credentials, request: command } : command))
      setPending(undefined)
      setRefresh(value => value + 1)
      setNotice('Update saved.')
      await changed?.()
      return true
    } catch (reason) {
      if (reason instanceof ApiError && reason.status >= 400 && reason.status < 500 && reason.status !== 429) {
        setPending(undefined)
        setRefresh(value => value + 1)
        await changed?.()
      }
      setError(message(reason))
      return false
    } finally { locked.current = false; setBusy(false) }
  }
  function reload() {
    setError('')
    setRefresh(value => value + 1)
    void changed?.().catch(reason => setError(message(reason)))
  }
  return { view, busy, error, notice, pending, send, refresh: reload }
}

type QuantityRow = { skuId: string; name: string; code: string; color: string; size: string; quantity: number }
export function QuantityFields({ rows }: { rows: QuantityRow[] }) {
  return <div className="fulfillment-quantities">{rows.map(row => <label key={row.skuId}>
    <span>{row.name} <small>{row.color} · {row.size} · {row.code} · up to {row.quantity}</small></span>
    <input name={'qty-' + row.skuId} aria-label={`Quantity for ${row.code}`} type="number" inputMode="numeric" min={0} max={row.quantity}
      step={1} defaultValue={0} />
  </label>)}</div>
}
export function selectedItems(form: HTMLFormElement) {
  return [...new FormData(form)].filter(([key, value]) => key.startsWith('qty-') && Number(value) > 0)
    .map(([key, value]) => ({ skuId: key.slice(4), quantity: Number(value) }))
}

export function ShipmentTimeline({ view }: { view: FulfillmentView }) {
  return view.events.length ? <details className="fulfillment-timeline"><summary>Shipment and aftercare timeline</summary>
    <ol className="order-events">{[...view.events].reverse().map(event => <li key={event.id}>
      <strong>{events[event.action] ?? event.action}</strong><small>{date(event.at)}{event.note ? ` · ${event.note}` : ''}</small>
    </li>)}</ol></details> : null
}

export function ShipmentCard({ shipment, children }: { shipment: FulfillmentView['shipments'][number]; children?: ReactNode }) {
  const total = shipment.lines.reduce((sum, line) => sum + line.quantity, 0)
  return <section className="fulfillment-card">
    <div className="admin-section-title"><h4>{shipment.exchangeId ? 'Replacement parcel' : 'Parcel'} · {total} {total === 1 ? 'piece' : 'pieces'}</h4>
      <span className="admin-state">{shipmentLabels[shipment.status]}</span></div>
    <dl className="fulfillment-meta"><div><dt>Courier</dt><dd>{shipment.courier}</dd></div><div><dt>Tracking number</dt><dd>{shipment.trackingNumber}</dd></div>
      {shipment.dispatchedAt && <div><dt>Dispatched</dt><dd>{date(shipment.dispatchedAt)}</dd></div>}
      {shipment.deliveredAt && <div><dt>Delivered</dt><dd>{date(shipment.deliveredAt)}</dd></div>}
    </dl>
    <ul className="order-lines">{shipment.lines.map((line, index) => <li key={`${line.skuId}-${index}`}>
      <div>{line.name}<small>{line.color} · {line.size} · {line.code}{line.location ? ` · ${line.location}` : ''}</small></div><strong>× {line.quantity}</strong>
    </li>)}</ul>
    {children}
  </section>
}

export function CustomerFulfillment({ reference, code, onChange }: { reference: string; code?: string; onChange: () => Promise<void> }) {
  const orderPath = '/customer/orders/' + reference
  const client = useFulfillment<RequestCommand>(code ? '/orders/guest/fulfillment' : orderPath + '/fulfillment',
    code ? '/orders/guest/aftercare' : orderPath + '/aftercare', code ? { reference, code } : undefined, onChange)
  const [choice, setChoice] = useState('')
  const [validation, setValidation] = useState('')
  const view = client.view
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const items = selectedItems(form)
    if (!items.length) { setValidation('Choose at least one piece'); return }
    setValidation('')
    const [action, shipmentId] = choice.split(':')
    if (await client.send({ operationId: crypto.randomUUID(), kind: action as RequestCommand['kind'], shipmentId,
      reason: String(fields.get('reason')), items })) setChoice('')
  }
  const shipment = view?.shipments.find(row => row.id === choice.split(':')[1])
  const rows = choice === 'cancellation' ? view?.cancellationItems.filter(item => item.quantity > 0)
    : shipment?.lines.filter(item => item.returnable > 0).map(item => ({ ...item, quantity: item.returnable }))
  const eligible = (parcel: FulfillmentView['shipments'][number], days: number) => !!days && parcel.status === 'delivered' &&
    !!parcel.deliveredAt && Date.now() - new Date(parcel.deliveredAt).getTime() <= days * 86400000 && parcel.lines.some(line => line.returnable > 0)
  return <section id="parcel-updates" tabIndex={-1} className="fulfillment-panel" aria-label="Delivery and aftercare">
    <div className="admin-section-title"><h2>Delivery &amp; aftercare</h2><button type="button" className="text-link" disabled={client.busy} onClick={client.refresh}>Refresh tracking</button></div>
    {(validation || client.error) && <p className="order-notice" role="alert">{validation || client.error}</p>}
    {client.notice && <p role="status">{client.notice}</p>}
    {client.pending && !client.busy && <button className="text-link" type="button" onClick={() => void client.send(client.pending!)}>Retry request</button>}
    {!view ? !client.error && <p role="status">Loading delivery details…</p> : <>
      {view.shipments.length ? view.shipments.map(parcel => <ShipmentCard key={parcel.id} shipment={parcel}>
        {view.enabled && <div className="admin-actions">
          {eligible(parcel, view.returnDays) && <button type="button" className="text-link" disabled={!!client.pending} onClick={() => setChoice('return:' + parcel.id)}>Request return</button>}
          {eligible(parcel, view.exchangeDays) && <button type="button" className="text-link" disabled={!!client.pending} onClick={() => setChoice('exchange:' + parcel.id)}>Request exchange</button>}
        </div>}
      </ShipmentCard>) : <p>Tracking details appear when the atelier dispatches your parcel.</p>}
      {view.enabled && view.cancellationItems.some(item => item.quantity > 0) && <button className="button secondary" type="button"
        disabled={!!client.pending} onClick={() => setChoice('cancellation')}>Request cancellation</button>}
      {rows?.length ? <form className="account-form fulfillment-card" onSubmit={submit} key={choice}>
        <fieldset disabled={client.busy || !!client.pending} className="finance-fields"><legend>{requestLabels[choice.split(':')[0] as RequestCommand['kind']]} request</legend>
          <p className="account-help">Enter a quantity for each piece you want to include. Leave the others at zero.</p>
          <QuantityFields rows={rows} /><label>Reason<textarea required minLength={3} maxLength={300} name="reason" rows={2} /></label>
          <div className="admin-actions"><button className="button primary" type="submit">{client.busy ? 'Sending…' : 'Send request'}</button>
            <button className="text-link" type="button" onClick={() => setChoice('')}>Close form</button></div>
        </fieldset>
      </form> : null}
      {view.cases.length > 0 && <div><h3>Requests</h3><ul className="order-events">{view.cases.map(ticket => <li key={ticket.id}>
        <strong>{requestLabels[ticket.kind]}</strong> · {requestStatus[ticket.status]}
        <small>{ticket.lines.map(line => `${line.quantity} × ${line.name}`).join(', ')}</small><small>{date(ticket.createdAt)}</small>
      </li>)}</ul></div>}
      <ShipmentTimeline view={view} />
    </>}
  </section>
}
