import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Fitting, Storefront } from '../api/operations/contracts'
import { phase1Enabled, phase1Request } from './phase1-api'
import { money } from './catalog'
import { useShop } from './shop'

type BoutiqueState = { content?: Storefront; loading: boolean }
const Boutique = createContext<BoutiqueState>({ loading: phase1Enabled })
export const useBoutiqueState = () => useContext(Boutique)
export const useBoutique = () => useBoutiqueState().content
export function BoutiqueProvider({ children }: { children:ReactNode }) {
  const [state, setState] = useState<BoutiqueState>({ loading: phase1Enabled })
  useEffect(()=>{
    if(!phase1Enabled) return
    const controller=new AbortController()
    void phase1Request<Storefront>('/storefront', { signal: controller.signal })
      .then(content => { if (!controller.signal.aborted) setState({ content, loading: false }) })
      .catch(() => { if (!controller.signal.aborted) setState({ loading: false }) })
    return ()=>controller.abort()
  },[])
  return <Boutique.Provider value={state}>{children}</Boutique.Provider>
}
export const fittingLabels = { requested:'Awaiting review', confirmed:'Appointment confirmed', in_progress:'In tailoring', ready:'Ready', completed:'Completed', cancelled:'Cancelled' }
export function FittingForm({ done }: { done:()=>void }) {
  const {customer,accountLoading}=useShop()
  const site=useBoutique()
  const [status,setStatus]=useState('')
  const [busy,setBusy]=useState(false)
  const [saved,setSaved]=useState(false)
  const dateFloor=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata',dateStyle:'short'}).format(new Date())
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields=new FormData(event.currentTarget)
    const value=(name:string)=>String(fields.get(name)??'').trim()
    const count=(name:string)=>value(name)?Number(value(name)):null
    setStatus('');setBusy(true)
    try {
      await phase1Request('/customer/fittings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
        occasion:value('occasion'),date:value('date'),name:value('name'),phone:value('phone'),requirements:value('requirements'),
        measurements:{bust:count('bust'),waist:count('waist'),hip:count('hip'),length:count('length')},
      })})
      setSaved(true)
    } catch(error) {setStatus(error instanceof Error ? error.message : 'The request could not be saved. Try again.')}
    finally {setBusy(false)}
  }
  if(accountLoading) return <p className="dialog-scroll fitting-form" role="status">Opening your account…</p>
  if(!customer) return <div className="dialog-scroll fitting-form"><p>Sign in to request a fitting and keep your measurements and updates together.</p>
    <Link className="button primary" to="/account/login" onClick={done}>Sign in</Link></div>
  if(saved) return <div className="dialog-scroll fitting-form" role="status"><p>Fitting request received. The atelier will review your preferred date.</p>
    <Link className="button primary" to="/account/fittings" onClick={done}>View your fittings</Link></div>
  return <form className="dialog-scroll fitting-form" onSubmit={submit}>
    <p>Allow approximately {site?.leadDays ?? 35} days for made-to-order work after the fitting.</p>
    <label>Occasion<input name="occasion" required minLength={3} maxLength={160} /></label>
    <label>Preferred date<input name="date" type="date" min={dateFloor} required /></label>
    <label>Name<input name="name" required minLength={2} maxLength={160} defaultValue={customer.fullName} /></label>
    <label>Contact phone<input name="phone" type="tel" required maxLength={24} defaultValue={customer.phone} /></label>
    <label>Garment requirements<textarea name="requirements" required minLength={3} maxLength={2500} rows={3} /></label>
    <fieldset className="finance-grid"><legend>Measurements in centimetres (optional)</legend>
      {['bust','waist','hip','length'].map(field=><label key={field} className="capitalize">{field}<input name={field} type="number" min="1" max="300" step="0.1" /></label>)}
    </fieldset>
    {status&&<p role="alert">{status}</p>}<button className="button primary" disabled={busy}>{busy?'Saving…':'Request fitting'}</button>
  </form>
}
export function MyFittings() {
  const {customer,accountLoading}=useShop()
  const [data,setData]=useState<Fitting[]>()
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!customer) return
    const controller=new AbortController()
    void phase1Request<{items:Fitting[]}>('/customer/fittings',{signal:controller.signal}).then(result=>setData(result.items)).catch(reason=>{
      if(!controller.signal.aborted) setError(reason.message)
    })
    return ()=>controller.abort()
  },[customer])
  return <div className="page-width order-page narrow"><h1>Your fittings</h1><Link className="text-link" to="/account">Back to account</Link>
    {accountLoading?<p role="status">Opening your account…</p>:!customer?<Link to="/account/login">Sign in</Link>:error?<p role="alert">{error}</p>:
      !data?<p role="status">Loading fittings…</p>:!data.length?<p>You have no fitting requests. <Link to="/#bespoke-appointment">Plan a fitting</Link>.</p>:
      data.map(request=><article className="fulfillment-card" key={request.id}><h2>{request.occasion}</h2><p>{fittingLabels[request.status]}</p>
        <p>Preferred date {request.date}</p>{request.slot&&<p>Appointment {new Date(request.slot).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})} IST</p>}
        {request.expectedDate&&<p>Expected completion {request.expectedDate}</p>}<p>{request.requirements}</p></article>)}
  </div>
}
export function ContactLinks({ directions = false }: { directions?: boolean }) {
  const business = useBoutique()?.business
  if (!business) return null
  const digits = business.phone.replace(/\D/g, '')
  const international = business.phone.trim().startsWith('+') && /^[1-9]\d{7,14}$/.test(digits)
  return <>
    {business.email && <a href={'mailto:' + business.email}>{business.email}</a>}
    {business.phone && <a href={'tel:' + (international ? '+' : '') + digits}>{business.phone}</a>}
    {international && <a href={'https://wa.me/' + digits}>WhatsApp</a>}
    {directions && business.address && <a href={'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(business.address.replace(/\s*\n\s*/g, ', '))}>Get directions</a>}
  </>
}

export function shippingSummary(site?: Storefront) {
  const rates = site?.shipping
  if (!rates) return 'Enter your PIN code at checkout to check delivery coverage and charges.'
  if (rates.feePaise === 0) return 'Free delivery to eligible PIN codes.'
  const fee = rates.feePaise === null ? 'Delivery fees vary by PIN code.' : 'Standard delivery is ' + money(rates.feePaise / 100) + '.'
  return rates.freeAtPaise === null ? fee : fee + ' Free delivery from ' + money(rates.freeAtPaise / 100) + ' after discounts.'
}

function ReturnWindows({windows}: {windows: NonNullable<Storefront['aftercare']>}) {
  const windowText = (kind: string, days: number) => days
    ? 'Request ' + kind + ' within ' + days + (days === 1 ? ' day' : ' days') + ' of delivery.'
    : 'Online requests for ' + kind + ' are currently unavailable.'
  return <>
    <p>{windowText('returns', windows.returnDays)}</p>
    <p>{windowText('exchanges', windows.exchangeDays)}</p>
    <p>Check your order for the options available at the time of purchase.</p>
  </>
}

export function PolicyPage({ page }: {page:'privacy'|'terms'|'returns'|'contact'}) {
  const {content,loading}=useBoutiqueState()
  const details=content?.business
  if (loading) return <p className="page-width stock-status" role="status">Loading boutique details…</p>
  const title={privacy:'Privacy policy',terms:'Terms and conditions',returns:'Return policy',contact:'Contact the atelier'}[page]
  if (page === 'contact') return <section className="contact-page page-width" aria-labelledby="contact-title">
    <div>
      <p className="eyebrow">Visit the boutique</p>
      <h1 id="contact-title">{title}</h1>
      {details?.description && <p className="contact-lede">{details.description}</p>}
      <div className="contact-links"><ContactLinks directions /></div>
      {!details?.email && !details?.phone && !details?.address && <p>Direct contact details are currently unavailable.</p>}
      <div className="contact-links">
        <Link className="text-link" to="/delivery">Delivery information</Link>
        <Link className="text-link" to="/returns">Returns and exchanges</Link>
      </div>
    </div>
    {(details?.address || details?.hours) && <div className="contact-details">
      {details.address && <div><h2>Address</h2><address>{details.address}</address></div>}
      {details.hours && <div><h2>Opening hours</h2><p className="boutique-copy">{details.hours}</p></div>}
    </div>}
  </section>
  const value = details?.[page]
  return <section className="page-width order-page narrow policy-page">
    <p className="eyebrow">Client care</p><h1>{title}</h1>
    {!!value&&<p className="boutique-copy">{value}</p>}
    {page === 'returns' && content?.aftercare && <ReturnWindows windows={content.aftercare}/>}
    {!value && !(page === 'returns' && content?.aftercare) && <p>This policy is currently unavailable. Please check again before placing your order.</p>}
    <div className="contact-links"><Link to="/contact" className="text-link">Contact the atelier</Link><ContactLinks /></div>
  </section>
}
