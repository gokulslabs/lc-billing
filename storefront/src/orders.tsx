import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Check, Copy, PackageOpen, ArrowRight } from 'lucide-react'
import { Photo, EmptyState } from './ui'
import { ContactLinks } from './boutique'
import { CustomerFulfillment } from './fulfillment'
import type { OrderDetail, OrderSummary, QuoteView } from '../api/orders/contracts'
import { InvoiceDownload, paymentLabel, paymentMethodLabel, inr } from './finance'
export { inr } from './finance'
import { ApiError, phase1Request } from './phase1-api'
import { useShop } from './shop'

export const statusLabel: Record<OrderSummary['status'], string> = {
  pending_confirmation: 'Pending confirmation', confirmed: 'Confirmed', processing: 'Processing',
  cancelled: 'Cancelled', expired: 'Expired',
}
export const dateLabel = (date: string) => new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
export const jsonPost = (body: object): RequestInit => ({
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
export const feedback = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.'
type Snapshot = QuoteView['snapshot']
type Address = Omit<Snapshot['address'], 'country'>
type SavedAddress = Address & { id: string; isDefault: boolean }
type Submission = { order: OrderDetail; guestCode: string | null }
type Cursor = { createdAt: string; before: string }
export type OrderPage = { items: OrderSummary[]; next: Cursor | null }
const recoveryKey = 'lc-checkout-submitting'
const receiptPath = (ref: string, code: string) => '/orders/guest/' + ref + '#' + code

// Only an opaque quote ID is persisted. A current owner session is still
// required to look up the outcome. Never store a receipt code or address.
function pendingQuote() {
  try { return localStorage.getItem(recoveryKey) || sessionStorage.getItem(recoveryKey) }
  catch { return null }
}
function rememberQuote(id: string, remove = false) {
  try {
    if (remove) {
      if (localStorage.getItem(recoveryKey) === id) localStorage.removeItem(recoveryKey)
      if (sessionStorage.getItem(recoveryKey) === id) sessionStorage.removeItem(recoveryKey)
    } else localStorage.setItem(recoveryKey,id)
  } catch { /* Keep the in-memory recovery option when storage is disabled. */ }
}

async function checkoutRequest<T>(path: string, body: object) {
  const controller = new AbortController()
  const timer = window.setTimeout(()=>controller.abort(),12000)
  try { return await phase1Request<T>(path,{ ...jsonPost(body), signal: controller.signal }) }
  finally { window.clearTimeout(timer) }
}

export function OrderAmounts({ totals }: { totals: Snapshot['totals'] }) {
  return <dl className="totals">
    <div><dt>Pieces</dt><dd>{inr(totals.merchandisePaise+(totals.discountPaise ?? 0))}</dd></div>
    {!!totals.discountPaise&&<div><dt>Promotion</dt><dd>−{inr(totals.discountPaise)}</dd></div>}
    <div><dt>Delivery</dt><dd>{totals.deliveryPaise === 0 ? 'Complimentary' : inr(totals.deliveryPaise)}</dd></div>
    <div><dt>Included tax</dt><dd>{inr(totals.includedTaxPaise)}</dd></div>
    <div className="total"><dt>Total</dt><dd>{inr(totals.totalPaise)}</dd></div>
  </dl>
}

export function OrderLines({ snapshot }: { snapshot: Snapshot }) {
  return <ul className="order-lines">{snapshot.lines.map(line => <li key={line.skuId}>
    <div><strong>{line.name}</strong><small>{line.color} · {line.size} · Qty {line.quantity}</small></div>
    <span>{inr(line.unitPaise * line.quantity - (line.discountPaise ?? 0))}</span>
  </li>)}</ul>
}

function AddressText({ address }: { address: Snapshot['address'] | Address }) {
  return <address>{address.recipientName}<br />{address.addressLine1}{address.addressLine2 && <><br />{address.addressLine2}</>}
    <br />{address.city}, {address.state} {address.pinCode}<br />India<br />{address.phone}</address>
}

export type StaffOrder = OrderDetail & { allocations: { skuId: string; location: string; quantity: number }[] }
export function OrderDetails({ order, staff = false }: { order: OrderDetail | StaffOrder; staff?: boolean }) {
  return <div className="order-detail">
    <div className="order-state">
      <strong>{statusLabel[order.status]}</strong><span>Payment {paymentLabel[order.paymentState]}</span>
      {staff && <span className="order-inventory">Stock {order.inventoryState}</span>}
    </div>
    {order.status === 'pending_confirmation' && <p>Stock held until {dateLabel(order.reservationExpiresAt)}.</p>}
    <OrderLines snapshot={order.snapshot} />
    <OrderAmounts totals={order.totals} />
    <section aria-label="Payment summary" className="order-payment">
      <h3>Payment</h3><p>{paymentMethodLabel[order.paymentMethod]}</p>
      <dl className="totals">
        <div><dt>Payments recorded</dt><dd>{inr(order.finance.collectedPaise)}</dd></div>
        <div><dt>Refunds recorded</dt><dd>{inr(order.finance.refundedPaise)}</dd></div>
        {order.creditPaise > 0 && <div><dt>Aftercare adjustments</dt><dd>{inr(order.creditPaise)}</dd></div>}
        <div className="total"><dt>Outstanding</dt><dd>{inr(order.finance.outstandingPaise)}</dd></div>
        {order.finance.refundDuePaise > 0 && <div><dt>Refund due</dt><dd>{inr(order.finance.refundDuePaise)}</dd></div>}
      </dl>
    </section>
    <div><h3>Delivery address</h3><AddressText address={order.snapshot.address} /><p className="order-email">{order.snapshot.email}</p></div>
    {staff && 'allocations' in order && order.allocations.length > 0 && <div><h3>Stock locations</h3><ul className="order-events">
      {order.allocations.map((row, index) => <li key={index}>{order.snapshot.lines.find(line => line.skuId === row.skuId)?.code} · {row.location} · Qty {row.quantity}</li>)}
    </ul></div>}
    <div><h3>Order history</h3><ol className="order-events">{order.events.map((event, index) => <li key={index}>
      <strong>{statusLabel[event.status]}</strong> · <time dateTime={event.at}>{dateLabel(event.at)}</time>
      {staff && <small>{event.by}{'staffId' in event && typeof event.staffId === 'string' ? ' · ' + event.staffId : ''}{event.reason ? ' · ' + event.reason : ''}</small>}
    </li>)}</ol></div>
  </div>
}

function OrderHeading({ reference }: { reference: string }) {
  return <h1 className="order-reference">Order <span>{reference}</span></h1>
}

function OrderShortcuts({ invoice }: { invoice: boolean }) {
  function jump(id: string) {
    // Don't replace the private guest code in the URL fragment.
    const destination = id === 'invoice-download'
      ? document.querySelector<HTMLButtonElement>('.order-invoice button')
      : document.getElementById(id)
    destination?.focus({ preventScroll: true })
    destination?.scrollIntoView({ block: 'start' })
  }
  return <nav className="order-shortcuts" aria-label="Order actions">
    <button className="text-link" onClick={() => jump('parcel-updates')}>Delivery &amp; aftercare</button>
    {invoice && <button className="text-link" onClick={() => jump('invoice-download')}>Invoice</button>}
  </nav>
}

function GuestAccess({ submission }: { submission: Submission }) {
  const [message, setMessage] = useState('')
  async function copy(value: string, success: string) {
    try {
      await navigator.clipboard.writeText(value)
      setMessage(success)
    } catch {
      setMessage('Copy the reference and guest access code manually, or bookmark this page.')
    }
  }
  if (!submission.guestCode) return <Link className="button secondary" to={'/account/orders/' + submission.order.reference}>View in your orders</Link>
  const link = receiptPath(submission.order.reference, submission.guestCode)
  return <section className="order-access">
    <h2>Track this order</h2>
    <p>Save your private link or keep the reference and access code together. Anyone with the link can see your order.</p>
    <div className="admin-actions">
      <button className="button primary" type="button" onClick={() => void copy(location.origin + link, 'Order link copied.')}>
        <Copy size={16} /> Copy private order link
      </button>
      <button className="text-link" type="button" onClick={() => void copy(submission.order.reference, 'Reference copied.')}>Copy reference</button>
    </div>
    <label>Guest access code<input readOnly value={submission.guestCode} onFocus={event => event.currentTarget.select()} /></label>
    {message && <p role="status">{message}</p>}
  </section>
}

export function LiveCheckout() {
  const { customer, bag, accountLoading, openOverlay, overlay, reloadBag } = useShop()
  const navigate = useNavigate()
  const [enabled, setEnabled] = useState<boolean>()
  const [codEnabled, setCodEnabled] = useState(false)
  const [ paymentMethod, setPaymentMethod ] = useState<Snapshot['paymentMethod']>('manual')
  const [addresses, setAddresses] = useState<SavedAddress[]>([])
  const [selected, setSelected] = useState('')
  const [typedPin, setTypedPin] = useState('')
  const [service, setService] = useState<{ pin: string; serviceable: boolean; cod: boolean; region: { name: string } | null }>()
  const pin = (selected ? addresses.find(address => address.id === selected)?.pinCode : typedPin) ?? ''
  const resolvedService = service?.pin === pin ? service : undefined
  const offersCod = codEnabled && (resolvedService?.cod ?? true)
  const [quote, setQuote] = useState<QuoteView>()
  useEffect(() => {
    if (overlay === 'bag') setQuote(undefined)
  }, [overlay])
  const summaryHeading = useRef<HTMLHeadingElement>(null)
  const [received, setReceived] = useState<Submission>()
  const [recover, setRecover] = useState(pendingQuote)
  const [canRetry,setCanRetry] = useState(false)
  const submitting = useRef(false)
  const [attempt,setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [expired, setExpired] = useState(false)
  const [problem, setProblem] = useState('')
  const alert = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (problem && !busy) alert.current?.focus()
  }, [problem, busy])
  const [addressError, setAddressError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void phase1Request<{ enabled: boolean; codEnabled: boolean }>('/checkout/status', { signal: controller.signal })
      .then(result => { setEnabled(result.enabled); setCodEnabled(result.codEnabled) })
      .catch(() => { if (!controller.signal.aborted) { setProblem('Reconnect and reload to check checkout availability.'); setEnabled(false) } })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!customer) { setAddresses([]); setSelected(''); return }
    const controller = new AbortController()
    setAddressError('')
    void phase1Request<{ items: SavedAddress[] }>('/customer/addresses', { signal: controller.signal }).then(({ items }) => {
      setAddresses(items)
      setSelected((items.find(row => row.isDefault) ?? items[0])?.id ?? '')
    }).catch(error => { if (!controller.signal.aborted) setAddressError(feedback(error)) })
    return () => controller.abort()
  }, [customer?.id]) // Loading on account change avoids overwriting an address choice during cart refresh.
  useEffect(() => {
    if (!/^[1-9][0-9]{5}$/.test(pin)) return
    const controller = new AbortController()
    void phase1Request<Omit<NonNullable<typeof service>, 'pin'>>('/delivery/serviceability?pin=' + pin, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setService({ ...result, pin }); if (!result.cod) setPaymentMethod('manual') } })
      .catch(() => { /* The server revalidates serviceability when quoting. */ })
    return () => controller.abort()
  }, [pin])
  useEffect(() => {
    if (!quote) return
    summaryHeading.current?.focus({ preventScroll: true })
    summaryHeading.current?.closest('section')?.scrollIntoView({ block: 'start' })
    const remaining = new Date(quote.expiresAt).getTime() - Date.now()
    setExpired(remaining <= 0)
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [quote])

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const value = (name: string) => String(fields.get(name) ?? '').trim()
    const destination = selected ? { addressId: selected } : { address: {
      recipientName: value('recipientName'), phone: value('phone'), addressLine1: value('addressLine1'),
      addressLine2: value('addressLine2'), city: value('city'), state: value('state'), pinCode: value('pinCode'),
    } }
    setBusy(true)
    setProblem('')
    setQuote(undefined)
    try {
      setQuote(await checkoutRequest<QuoteView>('/checkout/quotes',
        { destination, ...(value('coupon') ? {code:value('coupon').toUpperCase()} : {}), paymentMethod: offersCod ? paymentMethod : 'manual', ...(customer ? {} : { email: value('email') }), cartReminder: fields.has('cartReminder') }))
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'We couldn’t review your bag. Reconnect and try again.')
    } finally { setBusy(false) }
  }

  function finish(id: string, result: Submission) {
    rememberQuote(id,true)
    setReceived(result)
    setRecover(null)
    void reloadBag().catch(()=>{})
    if (result.guestCode) {
      navigate(receiptPath(result.order.reference,result.guestCode), { replace:true, state:{ orderReceived:true } })
    } else window.scrollTo(0,0)
  }

  function rejected(id: string, message: string) {
    rememberQuote(id,true)
    setRecover(null)
    setQuote(undefined)
    setProblem(message)
    void reloadBag().catch(()=>{})
  }

  async function place(id: string) {
    if (submitting.current) return
    const other = pendingQuote()
    if (other && other !== id) { setRecover(other); return }
    if (!navigator.onLine) { setProblem("You're offline. Reconnect to continue."); return }
    submitting.current = true
    setBusy(true)
    setCanRetry(false)
    setProblem('')
    rememberQuote(id)
    try {
      const result = await checkoutRequest<Submission>('/checkout/orders',{quoteId:id})
      finish(id,result)
    } catch (error) {
      if (error instanceof ApiError && [400,409].includes(error.status) && error.payload?.code !== 'SHOP_SESSION_CHANGED') {
        rejected(id,error.message)
      } else {
        setRecover(id)
        setAttempt(n=>n+1)
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  useEffect(()=>{
    const online = () => setAttempt(n=>n+1)
    const changed = (event: StorageEvent) => {
      if (event.key === recoveryKey && event.newValue && !submitting.current) setRecover(event.newValue)
    }
    window.addEventListener('online',online)
    window.addEventListener('storage',changed)
    return ()=>{ window.removeEventListener('online',online); window.removeEventListener('storage',changed) }
  },[])

  useEffect(()=>{
    if (!recover || accountLoading || submitting.current) return
    const id = recover
    let stopped = false
    setBusy(true)
    setCanRetry(false)
    async function check() {
      for (const delay of [0,800,2000]) {
        if (delay) await new Promise(resolve=>window.setTimeout(resolve,delay))
        if (stopped) return
        if (!navigator.onLine) { setProblem("You're offline. Reconnect to check this order."); return }
        setProblem('We’re checking whether your order was received. Please don’t place another order.')
        try {
          const result = await checkoutRequest<Submission | undefined>('/checkout/recovery',{quoteId:id})
          if (stopped) return
          if (result) { finish(id,result); return }
          setCanRetry(true)
          setProblem('No order was found for this request. Retry the same request or check again.')
          return
        } catch (error) {
          if (stopped) return
          if (error instanceof ApiError && error.payload?.code === 'QUOTE_EXPIRED') {
            rejected(id,error.message)
            return
          }
          if (error instanceof ApiError && error.status < 500) break
        }
      }
      setProblem('We couldn’t confirm your order. Check again in the original account or contact the atelier before ordering again.')
    }
    void check().finally(()=>{ if (!stopped) setBusy(false) })
    return ()=>{ stopped=true }
  },[recover,attempt,accountLoading,customer?.id])

  if (recover) return <div className="page-width order-page narrow">
    <h1>Check your order</h1>
    <p role="status">{problem || 'Checking your request…'}</p>
    {!busy && <div className="order-recovery">
      {canRetry && enabled && <button className="button primary" onClick={()=>void place(recover)}>Retry same request</button>}
      <button className="button secondary" onClick={()=>setAttempt(n=>n+1)}>Check again</button>
      <Link to="/contact" className="text-link">Contact the atelier</Link>
      <button className="text-link" onClick={()=>{
        if (window.confirm('Only continue after checking with the atelier. This does not cancel any existing order.')) {
          rejected(recover,'Check your order history before requesting another order.')
        }
      }}>Dismiss after checking</button>
    </div>}
  </div>

  if (received) return <div className="page-width order-page narrow">
    <p className="eyebrow">Order request received</p>
    <h1>Thank you.</h1>
    <p>Order reference <strong>{received.order.reference}</strong></p>
    <p>{received.order.status === 'pending_confirmation' ? 'The atelier can confirm your order while the stock is held.' : statusLabel[received.order.status]} No payment was collected at checkout.</p>
    <GuestAccess submission={received} />
    <OrderDetails order={received.order} />
    <div className="flex flex-wrap gap-x-4 gap-y-2"><ContactLinks /></div>
  </div>
  if (accountLoading || enabled === undefined) return <p className="account-loading" role="status">Opening checkout…</p>
  if (!enabled) return <div className="page-width order-page narrow">
    <h1>Checkout</h1><p role="status">New checkout requests are currently unavailable.</p>
    {problem && <p className="order-notice" role="alert">{problem}</p>}
    <Link className="text-link" to="/collections">Continue shopping</Link>
  </div>

  return <div className="checkout-page page-width">
    <section className="page-intro narrow">
      <p className="eyebrow">{customer ? 'Your account' : 'Guest checkout'}</p>
      <h1>Checkout</h1>
      {customer ? <p>Shopping as {customer.email}</p> : <p>No account needed. <Link className="text-link" to="/account/login">Sign in</Link> for saved addresses.</p>}
    </section>
    {problem && <p className="order-notice" ref={alert} tabIndex={-1} role="alert">{problem}</p>}
    {!bag.length && !quote ? <div className="empty-state narrow"><h2>Your bag is empty</h2>
      <Link className="button primary" to="/collections">Continue shopping</Link></div> : <div className="checkout-layout grid lg:grid-cols-2">
      <form className="checkout-form" onSubmit={review} onChange={() => { if (quote) setQuote(undefined) }}>
        {!customer && <fieldset className="checkout-section">
          <legend>Contact</legend>
          <div className="checkout-fields">
            <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
          </div>
        </fieldset>}
        <fieldset className="checkout-section">
          <legend>Delivery details</legend>
          <div className="checkout-fields">
            {addressError && <p role="status">{addressError}</p>}
            {!!addresses.length && <label>Delivery address<select value={selected} onChange={event => setSelected(event.target.value)}>
              {addresses.map(item => <option key={item.id} value={item.id}>{item.addressLine1}, {item.city}{item.isDefault ? ' (default)' : ''}</option>)}
              <option value="">Use a different address</option>
            </select></label>}
            {selected ? <AddressText address={addresses.find(item => item.id === selected)!} /> : <>
              <div className="address-grid">
                <label>Recipient<input name="recipientName" minLength={2} maxLength={100} autoComplete="shipping name" defaultValue={customer?.fullName} required /></label>
                <label>Delivery phone<input name="phone" type="tel" minLength={8} maxLength={24} autoComplete="shipping tel" defaultValue={customer?.phone} required /></label>
              </div>
              <label>Address line 1<input name="addressLine1" minLength={3} maxLength={200} autoComplete="shipping address-line1" required /></label>
              <label>Address line 2 <small>Optional</small><input name="addressLine2" maxLength={200} autoComplete="shipping address-line2" /></label>
              <div className="address-grid">
                <label>City<input name="city" minLength={2} maxLength={100} autoComplete="shipping address-level2" required /></label>
                <label>State or union territory<input name="state" minLength={2} maxLength={100} autoComplete="shipping address-level1" required /></label>
              </div>
              <label>PIN code<input name="pinCode" value={typedPin} onChange={event => setTypedPin(event.target.value)} maxLength={6} inputMode="numeric" pattern="[1-9][0-9]{5}" autoComplete="shipping postal-code" required /></label>
            </>}
            {resolvedService?.region && <p role="status">Delivery region · {resolvedService.region.name}</p>}
            {resolvedService && !resolvedService.serviceable && <p className="order-notice" role="status">Delivery is unavailable for this PIN code.</p>}
          </div>
        </fieldset>
        <fieldset className="checkout-section">
          <legend>Payment</legend>
          <div className="checkout-fields">
            <label>Payment method{offersCod ? <select value={paymentMethod} disabled={busy} onChange={event => {
              setPaymentMethod(event.target.value === 'cod' ? 'cod' : 'manual')
            }}><option value="manual">Arrange with the atelier</option><option value="cod">Cash on delivery</option></select>
              : <span className="checkout-payment-value">Arrange with the atelier</span>}</label>
            <p className="account-help">{offersCod && paymentMethod === 'cod' ? 'Pay when your parcel arrives.' : 'Arrange payment directly with the atelier.'} You won’t be charged at checkout.</p>
            <details className="checkout-promotion">
              <summary>Add a promotion code</summary>
              <label>Promotion code<input name="coupon" maxLength={32} autoComplete="off" /></label>
            </details>
          </div>
        </fieldset>
        <label className="account-checkbox"><input name="cartReminder" type="checkbox" /> Email me one reminder if I leave this bag without ordering.</label>
        <button className="button primary" type="submit" disabled={busy}>{busy && !quote ? 'Checking your bag…' : quote ? 'Refresh quote' : 'Review order'} <ArrowRight size={17} /></button>
      </form>
      <section className="checkout-summary" aria-labelledby="phase4-summary">
        <div className="summary-heading"><h2 id="phase4-summary" ref={summaryHeading} tabIndex={-1}>Order summary</h2>
          <button className="text-link" type="button" disabled={busy} onClick={() => openOverlay('bag')}>Edit bag</button></div>
        {quote ? <>
          <div className="review-address"><strong>Deliver to</strong><AddressText address={quote.snapshot.address} /></div>
          <OrderLines snapshot={quote.snapshot} />
          <OrderAmounts totals={quote.snapshot.totals} />
          <p className="checkout-demo-note">{paymentMethodLabel[quote.snapshot.paymentMethod ?? 'manual']}</p>
          {expired ? <p className="order-notice" role="status">Your quote expired. Refresh it to review current prices and stock.</p>
            : <p className="checkout-demo-note">Quote valid until {dateLabel(quote.expiresAt)}. Stock is held after you send the request.</p>}
          <button className="button primary" type="button" disabled={busy || expired} onClick={() => void place(quote.id)}>
            {busy ? 'Saving…' : 'Request order'}
          </button>
          <p className="checkout-demo-note">The atelier must confirm your order. No payment is collected here.</p>
        </> : <>
          <ul className="order-lines">{bag.map(line => <li key={line.skuId}>
            {line.image && <Photo name={line.image} alt="" thumbnail />}
            <div><strong>{line.productName}</strong><small>{line.color} · {line.size} · Qty {line.quantity}</small></div>
            <span>{inr((line.pricePaise ?? 0) * line.quantity)}</span>
          </li>)}</ul>
          <dl className="totals"><div className="total"><dt>Pieces subtotal</dt><dd>{inr(bag.reduce((sum, item) => sum + (item.pricePaise ?? 0) * item.quantity, 0))}</dd></div></dl>
          <p>Review your order to confirm current prices, delivery and tax.</p>
        </>}
      </section>
    </div>}
  </div>
}

export function CustomerOrders() {
  const { customer, accountLoading } = useShop()
  const { reference } = useParams()
  const [page, setPage] = useState<OrderPage>()
  const [order, setOrder] = useState<OrderDetail>()
  const [problem, setProblem] = useState('')
  const [loadingMore, setLoadingMore] = useState(false)
  useEffect(() => {
    setOrder(undefined)
    setPage(undefined)
    setProblem('')
    if (!customer) return
    const controller = new AbortController()
    const signal = controller.signal
    const failed = (error: unknown) => { if (!signal.aborted) setProblem(feedback(error)) }
    if (reference) void phase1Request<OrderDetail>('/customer/orders/' + encodeURIComponent(reference), { signal }).then(setOrder).catch(failed)
    else void phase1Request<OrderPage>('/customer/orders', { signal }).then(setPage).catch(failed)
    return () => controller.abort()
  }, [customer?.id, reference])
  async function more(next: Cursor) {
    if (loadingMore) return
    setLoadingMore(true)
    try {
      const result = await phase1Request<OrderPage>('/customer/orders?' + new URLSearchParams(next))
      setPage(current => ({ items: [...current?.items ?? [], ...result.items], next: result.next }))
    } catch (error) { setProblem(feedback(error)) }
    finally { setLoadingMore(false) }
  }
  return <div className="page-width order-page narrow">
    <p className="eyebrow">Client account</p>
    {reference ? <OrderHeading reference={reference} /> : <h1>Your orders</h1>}
    {reference ? <Link className="text-link" to="/account/orders">All orders</Link> : <Link className="text-link" to="/account">Back to account</Link>}
    {accountLoading ? <p role="status">Opening your orders…</p> : !customer ? <p><Link to="/account/login" className="text-link">Sign in</Link> to see orders linked to your account.</p> : <>
      {problem && <p className="order-notice" role="alert">{problem}</p>}
      {order && <><OrderShortcuts invoice={!!order.invoiceNumber} /><OrderDetails order={order} />
        <CustomerFulfillment reference={order.reference} onChange={async () => {
          setOrder(await phase1Request<OrderDetail>('/customer/orders/' + order.reference))
        }} />
        {order.invoiceNumber && <InvoiceDownload number={order.invoiceNumber} sample={order.invoiceSample} path={'/customer/orders/' + order.reference + '/invoice'} />}</>}
      {page && (page.items.length ? <ul className="order-list">{page.items.map(item => <li key={item.reference}>
        <Link to={'/account/orders/' + item.reference}><strong>{item.reference}</strong><span>{statusLabel[item.status]} · {inr(item.totals.totalPaise)}</span></Link>
        <small>{dateLabel(item.createdAt)} · Payment {paymentLabel[item.paymentState]}</small>
      </li>)}</ul> : <EmptyState icon={<PackageOpen />} title="No orders yet" description="Orders placed while signed in will appear here." />)}
      {page?.next && <button className="button secondary" type="button" disabled={loadingMore} onClick={() => void more(page.next!)}>Load more orders</button>}
      {!page && !order && !problem && <p role="status">Loading your orders…</p>}
    </>}
  </div>
}

export function GuestOrder() {
  const { reference: fromLink } = useParams()
  const { hash, state } = useLocation()
  const navigate = useNavigate()
  const [order, setOrder] = useState<OrderDetail>()
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setOrder(undefined)
    setProblem('')
    if (!fromLink || !hash) return
    const controller = new AbortController()
    setBusy(true)
    void phase1Request<OrderDetail>('/orders/guest', { ...jsonPost({ reference: fromLink, code: hash.slice(1) }), signal: controller.signal })
      .then(setOrder).catch(error => { if (!controller.signal.aborted) setProblem(feedback(error)) })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [fromLink, hash])
  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setProblem('')
    setBusy(true)
    try {
      const reference = String(fields.get('reference')).trim().toUpperCase()
      const code = String(fields.get('code')).trim()
      setOrder(await phase1Request<OrderDetail>('/orders/guest', jsonPost({ reference, code })))
      navigate(receiptPath(reference, code), { replace: true })
    } catch (error) { setProblem(feedback(error)) }
    finally { setBusy(false) }
  }
  return <div className="page-width order-page narrow">
    {order && state?.orderReceived ? <p className="receipt-mark eyebrow" role="status"><Check size={19} /> Order request received.</p> : <p className="eyebrow">Guest orders</p>}
    {order ? <OrderHeading reference={order.reference} /> : <h1>Find a guest order</h1>}
    {order ? <>
      {state?.orderReceived && order.status === 'pending_confirmation' && <p>The atelier still needs to confirm your order. No payment was taken at checkout.</p>}
      {hash && <OrderShortcuts invoice={!!order.invoiceNumber} />}
      {hash && <GuestAccess submission={{ order, guestCode: hash.slice(1) }} />}
      <OrderDetails order={order} />
      {hash && <CustomerFulfillment reference={order.reference} code={hash.slice(1)} onChange={async () => {
        setOrder(await phase1Request<OrderDetail>('/orders/guest', jsonPost({ reference: order.reference, code: hash.slice(1) })))
      }} />}
      {hash && order.invoiceNumber && <InvoiceDownload number={order.invoiceNumber} sample={order.invoiceSample} path="/orders/guest/invoice"
        init={jsonPost({ reference: order.reference, code: hash.slice(1) })} />}
    </> : <>
      <p>Enter the reference and private access code shown when you placed your order.</p>
      <form className="account-form order-lookup" onSubmit={lookup}>
        <label>Order reference<input name="reference" defaultValue={fromLink} autoComplete="off" required maxLength={19} /></label>
        <label>Private access code<input name="code" type="password" autoComplete="off" required minLength={43} maxLength={43} /></label>
        {problem && <p className="order-notice" role="alert">{problem}</p>}
        <button className="button primary" disabled={busy} type="submit">{busy ? 'Opening order…' : 'Find order'}</button>
      </form>
    </>}
    <Link className="text-link" to="/contact">Need help? Contact the atelier</Link>
  </div>
}
