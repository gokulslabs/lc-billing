import {Scan} from './scan'
import { useEffect, useState, type FormEvent } from 'react'
import type { PublicProduct } from '../../api/catalog/contracts'
import type { FulfillmentView, StaffCommand } from '../../api/fulfillment/contracts'
import { inr } from '../finance'
import { QuantityFields, requestLabels, requestStatus, selectedItems, ShipmentCard, ShipmentTimeline, useFulfillment } from '../fulfillment'
import { phase1Request } from '../phase1-api'

type Shipment = FulfillmentView['shipments'][number]
type Ticket = FulfillmentView['cases'][number]
type Command = StaffCommand extends infer Input ? Input extends StaffCommand ? Omit<Input, 'operationId'> : never : never
const shipmentActions = {
  draft: [['dispatch', 'Dispatch parcel'], ['cancel_shipment', 'Cancel shipment']],
  dispatched: [['deliver', 'Mark delivered'], ['fail', 'Record failed delivery'], ['start_rto', 'Start return to origin']],
  delivered: [], failed: [['retry_delivery', 'Retry delivery'], ['start_rto', 'Start return to origin']],
  returning: [['receive_rto', 'Receive RTO parcel']], returned: [], cancelled: [],
} as const
const requiredShipmentReason: readonly string[] = ['fail', 'start_rto', 'cancel_shipment']

function CourierFields({ shipment }: { shipment?: Shipment }) {
  return <div className="finance-grid"><label>Courier<input name="courier" required minLength={2} maxLength={80} defaultValue={shipment?.courier} /></label>
    <label>Tracking number<input name="trackingNumber" required minLength={3} maxLength={80} defaultValue={shipment?.trackingNumber} /></label></div>
}

function ShipmentControls({ shipment, path, locked, submit }: { shipment: Shipment; path: string; locked: boolean; submit: (command: Command) => Promise<boolean> }) {
  const [choice, setChoice] = useState<(typeof shipmentActions)[keyof typeof shipmentActions][number][0] | ''>('')
  const [edit, setEdit] = useState(false)
  async function act(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    if (choice && await submit({ action: choice, shipmentId: shipment.id, reason: String(fields.get('reason')) || undefined })) setChoice('')
  }
  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    if (await submit({ action: 'edit_shipment', shipmentId: shipment.id,
      courier: String(fields.get('courier')), trackingNumber: String(fields.get('trackingNumber')) })) setEdit(false)
  }
  return <div className="fulfillment-controls">
    {shipment.status !== 'cancelled' && <div className="admin-actions">
      <a className="text-link" href={'/api/v1' + path + '/' + shipment.id + '/picking'}>Download picking list</a>
      <a className="text-link" href={'/api/v1' + path + '/' + shipment.id + '/packing'}>Download packing slip</a>
      {shipment.status === 'draft' && <button type="button" className="text-link" disabled={locked} onClick={() => setEdit(!edit)}>{edit ? 'Close courier form' : 'Edit courier details'}</button>}
    </div>}
    {edit && shipment.status === 'draft' && <form onSubmit={update} className="finance-fields">
      <CourierFields shipment={shipment} /><button type="submit" className="button secondary" disabled={locked}>Save courier details</button>
    </form>}
    {shipmentActions[shipment.status].length > 0 && <form onSubmit={act} className="finance-fields" key={shipment.status}>
      <label>Shipment action<select value={choice} required onChange={event => setChoice(event.target.value as typeof choice)}>
        <option value="">Choose an action</option>{shipmentActions[shipment.status].map(([action, name]) => <option value={action} key={action}>{name}</option>)}
      </select></label>
      <label>Shipment note<input name="reason" minLength={3} maxLength={300} required={requiredShipmentReason.includes(choice)} /></label>
      <button type="submit" className="button secondary" disabled={locked || !choice}>Save shipment update</button>
    </form>}
  </div>
}

function ReplacementForm({ ticket, locked, submit }: { ticket: Ticket; locked: boolean; submit: (command: Command) => Promise<boolean> }) {
  const [page, setPage] = useState<{ items: PublicProduct[]; next: string | null }>()
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Record<string, number>>({})
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(false)
  async function load() {
    setLoading(true); setProblem('')
    try {
      const result = await phase1Request<{ items: PublicProduct[]; next: string | null }>('/products' + (page?.next ? '?' + new URLSearchParams({ after: page.next }) : ''))
      setPage({ ...result, items: [...page?.items ?? [], ...result.items] })
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Unable to load replacement pieces') }
    finally { setLoading(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const items = Object.entries(selected).filter(([, quantity]) => quantity > 0).map(([skuId, quantity]) => ({ skuId, quantity }))
    if (await submit({ action: 'create_shipment', exchangeId: ticket.id, courier: String(fields.get('courier')),
      trackingNumber: String(fields.get('trackingNumber')), items })) { setSelected({}); event.target instanceof HTMLFormElement && event.target.reset() }
  }
  const variants = page?.items.flatMap(product => product.skus.filter(sku => sku.available).map(sku => ({ ...sku, name: product.name }))) ?? []
  const pieces = ticket.lines.reduce((sum, item) => sum + item.quantity, 0)
  const count = Object.values(selected).reduce((sum, qty) => sum + qty, 0)
  const total = variants.reduce((sum, row) => sum + (selected[row.id] ?? 0) * row.pricePaise, 0)
  return <details className="fulfillment-timeline"><summary>Prepare replacement parcel</summary>
    <p>Select {pieces} {pieces === 1 ? 'piece' : 'pieces'} worth {inr(ticket.replacementValuePaise)}. Current selection {count} · {inr(total)}.</p>
    {problem && <p role="alert" className="admin-alert">{problem}</p>}
    {!page || page.next ? <button type="button" className="text-link" disabled={loading || locked} onClick={() => void load()}>
      {loading ? 'Loading catalogue…' : page ? 'Load more pieces' : 'Load replacement catalogue'}</button> : null}
    {page && <form className="finance-fields" onSubmit={save}>
      <label>Find a replacement<input value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="fulfillment-quantities fulfillment-catalogue">{variants.filter(row => `${row.name} ${row.code} ${row.color} ${row.size}`.toLowerCase().includes(search.toLowerCase().trim())).map(row => <label key={row.id}>
        <span>{row.name}<small>{row.code} · {row.color} · {row.size} · {inr(row.pricePaise)}</small></span>
        <input aria-label={`Replacement quantity for ${row.code}`} type="number" min={0} max={pieces} step={1} inputMode="numeric" value={selected[row.id] ?? 0}
          onChange={event => setSelected({ ...selected, [row.id]: Number(event.target.value) })} />
      </label>)}</div>
      <CourierFields /><button type="submit" className="button secondary" disabled={locked || count !== pieces || total !== ticket.replacementValuePaise}>Allocate replacement and create shipment</button>
    </form>}
  </details>
}

function AftercareControls({ reference,ticket, shipment, receivingLocations, exchangeCreditEnabled, hasReplacement, locked, submit }: { reference:string;ticket: Ticket; shipment?: Shipment; receivingLocations?: FulfillmentView['receivingLocations']; exchangeCreditEnabled?: boolean; hasReplacement: boolean; locked: boolean; submit: (command: Command) => Promise<boolean> }) {
  async function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const reason = String(fields.get('reason'))
    if (ticket.status === 'received') {
      const items = ticket.lines.map(line => ({ skuId: line.skuId, sellable: Number(fields.get(`sellable-${line.skuId}`)),
        locationId: String(fields.get(`location-${line.skuId}`) ?? '') || undefined, damaged: Number(fields.get(`damaged-${line.skuId}`)), nonSellable: Number(fields.get(`nonSellable-${line.skuId}`)) }))
      await submit({ action: 'inspect_case', caseId: ticket.id, reason, items })
    } else if (ticket.status === 'approved') await submit({ action: 'receive_case', caseId: ticket.id, reason })
    else await submit({ action: fields.get('decision') === 'reject_case' ? 'reject_case' : 'approve_case', caseId: ticket.id, reason })
  }
  const actionable = ['requested', 'received'].includes(ticket.status) || (ticket.status === 'approved' && ['return', 'exchange'].includes(ticket.kind))
  return <section className="fulfillment-card">
    <div className="admin-section-title"><h4>{requestLabels[ticket.kind]}</h4><span className="admin-state">{requestStatus[ticket.status]}</span></div>
    <p>{ticket.reason}</p>
    <ul className="order-lines">{ticket.lines.map(line => <li key={line.skuId}><div>{line.name}<small>{line.code} · {line.color} · {line.size}</small>
      {ticket.status === 'inspected' && <small>{line.sellable} sellable · {line.damaged} damaged · {line.nonSellable} non-sellable</small>}</div><strong>× {line.quantity}</strong></li>)}</ul>
    {ticket.creditPaise > 0 && <p>Merchandise credit {inr(ticket.creditPaise)}. Review the order balance in Payments.</p>}
    {ticket.status==='received'&&<Scan reference={reference} shipmentId={ticket.shipmentId??undefined} caseId={ticket.id}/>}
    {actionable && <form className="finance-fields" onSubmit={decide} key={ticket.status}>
      {ticket.status === 'requested' && <label>Review decision<select name="decision"><option value="approve_case">Approve request</option><option value="reject_case">Decline request</option></select></label>}
      {ticket.status === 'received' && ticket.lines.map(line => <fieldset className="fulfillment-disposition" key={line.skuId}>
        <legend>{line.code} · {line.quantity} received</legend>
        {!!receivingLocations?.length && <label>Receiving location<select name={`location-${line.skuId}`}>
          <option value="">{shipment?.lines.filter(part => part.skuId === line.skuId).length === 1
            ? 'Return to original stock location' : 'Choose location for sellable pieces'}</option>
          {receivingLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
        </select></label>}
        {([['sellable', 'Sellable'], ['damaged', 'Damaged'], ['nonSellable', 'Non-sellable']] as const).map(([field, label]) => <label key={field}>
          {label}<input aria-label={`${label} ${line.code}`} name={`${field}-${line.skuId}`} required type="number" min={0} max={line.quantity} step={1} defaultValue={0} />
        </label>)}
      </fieldset>)}
      <label>Aftercare note<input name="reason" minLength={3} maxLength={300} required /></label>
      <button className="button secondary" type="submit" disabled={locked}>{ticket.status === 'received' ? 'Approve inspection' : ticket.status === 'approved' ? 'Receive returned pieces' : 'Save request decision'}</button>
    </form>}
    {ticket.kind === 'exchange' && ticket.status === 'inspected' && !ticket.exchangeCredited && !hasReplacement && <ReplacementForm ticket={ticket} locked={locked} submit={submit} />}
    {exchangeCreditEnabled && ticket.kind === 'exchange' && ticket.status === 'inspected' && !ticket.exchangeCredited && !hasReplacement &&
      <form className="finance-fields" onSubmit={event => {
        event.preventDefault()
        void submit({ action: 'resolve_exchange_credit', caseId: ticket.id, reason: String(new FormData(event.currentTarget).get('creditReason')) })
      }}>
        <label>Reason equal-value replacement is unavailable<input required minLength={3} maxLength={300} name="creditReason" /></label>
        <button type="submit" className="button secondary" disabled={locked}>Settle exchange as merchandise credit</button>
      </form>}
  </section>
}

export function OrderFulfillment({ reference, orderStatus, onChange, onDispatch }: { reference: string; orderStatus: string; onChange: () => Promise<void>; onDispatch: (value: boolean) => void }) {
  const path = '/staff/orders/' + reference + '/fulfillment'
  const client = useFulfillment<StaffCommand>(path, path, undefined, onChange, orderStatus)
  const [draft, setDraft] = useState(false)
  const [validation, setValidation] = useState('')
  const view = client.view
  const active = orderStatus === 'confirmed' || orderStatus === 'processing'
  const dispatched = view?.cancellationItems.some(row => row.dispatched > 0) ?? false
  useEffect(() => { onDispatch(dispatched) }, [dispatched, onDispatch])
  const locked = client.busy || !!client.pending || !view?.enabled
  const pickable = view?.cancellationItems.filter(item => item.pickable > 0).map(item => ({ ...item, quantity: item.pickable })) ?? []
  const submit = (command: Command) => client.send({ ...command, operationId: crypto.randomUUID() })
  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const items = selectedItems(form)
    if (!items.length) { setValidation('Choose at least one piece to ship'); return }
    const fields = new FormData(form)
    setValidation('')
    if (await submit({ action: 'create_shipment', courier: String(fields.get('courier')),
      trackingNumber: String(fields.get('trackingNumber')), items })) setDraft(false)
  }
  return <section className="fulfillment-panel" aria-label="Fulfillment and aftercare">
    <div className="admin-section-title"><div><h3>Fulfillment &amp; aftercare</h3><p>Pick parcels, record courier progress and inspect returned pieces.</p></div>
      <button type="button" className="text-link" disabled={client.busy} onClick={client.refresh}>Refresh fulfillment</button></div>
    {(validation || client.error) && <p className="admin-alert" role="alert">{validation || client.error}</p>}
    {client.notice && <p role="status">{client.notice}</p>}
    {client.pending && !client.busy && <button type="button" className="text-link" onClick={() => void client.send(client.pending!)}>Retry fulfillment update</button>}
    {!view ? !client.error && <p role="status">Loading fulfillment…</p> : <>
      {!view.enabled && <p>Fulfillment policy is unavailable.</p>}
      {view.enabled && active && pickable.length > 0 && <>
        <button className="button secondary" type="button" disabled={locked} onClick={() => setDraft(!draft)}>{draft ? 'Close shipment form' : 'Prepare shipment'}</button>
        {draft && <form className="admin-form-panel" onSubmit={prepare}><CourierFields /><QuantityFields rows={pickable} />
          <button className="button primary" type="submit" disabled={locked}>Create shipment</button></form>}
      </>}
      {!view.shipments.length&&<Scan reference={reference}/>}
      {view.shipments.length ? view.shipments.map(shipment => <ShipmentCard shipment={shipment} key={shipment.id}>
        {shipment.status==='draft'&&<Scan reference={reference} shipmentId={shipment.id}/>}
        <ShipmentControls shipment={shipment} submit={submit} locked={locked} path={path} />
      </ShipmentCard>) : <p>No shipments recorded.</p>}
      {view.cases.length ? view.cases.map(ticket => <AftercareControls reference={reference} key={ticket.id} ticket={ticket} submit={submit} locked={locked}
        shipment={view.shipments.find(shipment => shipment.id === ticket.shipmentId)} receivingLocations={view.receivingLocations} exchangeCreditEnabled={view.exchangeCreditEnabled}
        hasReplacement={view.shipments.some(shipment => shipment.exchangeId === ticket.id && shipment.status !== 'cancelled')} />) : <p>No aftercare requests.</p>}
      <ShipmentTimeline view={view} />
    </>}
  </section>
}
