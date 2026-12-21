import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ArrowRight, Eye, EyeOff, LogOut, UserRound } from 'lucide-react'
import { useBoutiqueState } from './boutique'
import { ApiError, phase1Enabled, phase1Request } from './phase1-api'
import { useShop, type Customer } from './shop'
import { EmptyState, Photo } from './ui'
import type { ReactNode } from 'react'

interface Address {
  id: string; recipientName: string; phone: string; addressLine1: string; addressLine2: string
  city: string; state: string; pinCode: string; isDefault: boolean
}

const blankAddress = { recipientName: '', phone: '', addressLine1: '', addressLine2: '', city: '', state: '', pinCode: '', isDefault: false }

function AccountEntry({ children }: { children: ReactNode }) {
  return <div className="account-entry page-width">
    <section className="account-auth">{children}</section>
    <figure className="account-entry-photo">
      <Photo name="silk-rose" alt="Campaign portrait of a rose saree in a stone atelier" responsive="(max-width: 700px) 100vw, 40vw" />
    </figure>
  </div>
}

function AccountAuth({ register, registrationEnabled }: { register: boolean; registrationEnabled: boolean }) {
  const { authenticate, accountError, accountLoading } = useShop()
  const navigate = useNavigate()
  const [reveal, setReveal] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitting(true)
    const form = new FormData(event.currentTarget)
    const payload = Object.fromEntries(form.entries()) as Record<string, string>
    try {
      await authenticate(register ? '/customer/register' : '/customer/session', payload)
      navigate('/account', { replace: true })
    } catch { /* The account form shows the API error. */ }
    finally { setSubmitting(false) }
  }
  return <AccountEntry>
    <p className="eyebrow">Ladies Collections · Client account</p>
    <h1>{register ? 'Create an account' : 'Sign in'}</h1>
    <p className="account-lede">{register ? 'Save your favourite pieces and delivery details.' : 'Find your saved pieces, delivery details and orders.'}</p>
    <form className="account-form" onSubmit={submit}>
      {register && <label>Full name<input name="fullName" autoComplete="name" minLength={2} maxLength={100} required /></label>}
      <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
      {register && <label>Phone number <span className="form-optional">Optional</span><input name="phone" type="tel" autoComplete="tel" maxLength={24} /></label>}
      <div className="password-field"><label>Password<input name="password" type={reveal ? 'text' : 'password'} autoComplete={register ? 'new-password' : 'current-password'} minLength={register ? 12 : 1} maxLength={128} required /></label>
        <button type="button" className="icon-button" aria-label={reveal ? 'Hide password' : 'Show password'} onClick={() => setReveal(!reveal)}>
          {reveal ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {register ? <p className="account-help">Use at least 12 characters.</p>
        : <Link className="text-link" to="/account/forgot">Forgot password?</Link>}
      {accountError && <p className="form-error" role="alert">{accountError}</p>}
      <button className="button primary" disabled={accountLoading || submitting} type="submit">{register ? 'Create account' : 'Sign in'} <ArrowRight size={16} /></button>
    </form>
    {registrationEnabled && <p className="account-switch">{register ? 'Already have an account?' : 'New to the house?'} <Link to={register ? '/account/login' : '/account/register'}>{register ? 'Sign in' : 'Create an account'}</Link></p>}
    {phase1Enabled && <Link className="text-link guest-lookup" to="/orders/guest">Track a guest order <ArrowRight size={15} /></Link>}
  </AccountEntry>
}

function Recovery({reset}:{reset:boolean}) {
  const [token] = useState(()=>reset ? window.location.hash.slice(1) : '')
  const [enabled,setEnabled] = useState<boolean>()
  const [busy,setBusy] = useState(false)
  const [done,setDone] = useState(false)
  const [problem,setProblem] = useState('')
  useEffect(()=>{
    if (reset) window.history.replaceState(window.history.state,'',window.location.pathname)
    const controller = new AbortController()
    phase1Request<{enabled:boolean}>('/customer/recovery',{signal:controller.signal})
      .then(result=>setEnabled(result.enabled))
      .catch(()=>{ if (!controller.signal.aborted) setEnabled(false) })
    return ()=>controller.abort()
  },[reset])

  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const password = data.get('password')
    if (reset && password !== data.get('confirm')) { setProblem('The two passwords must match.'); return }
    setProblem('')
    setBusy(true)
    try {
      await phase1Request(reset ? '/customer/reset' : '/customer/recovery',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify(reset ? {token,password} : {email:data.get('email')}),
      })
      setDone(true)
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : 'Please reconnect and try again.')
    } finally { setBusy(false) }
  }
  return <AccountEntry>
    <p className="eyebrow">Client account</p>
    <h1>{reset ? 'Reset password' : 'Forgot password?'}</h1>
    {enabled === undefined ? <p role="status">Checking availability…</p>
      : !enabled ? <p role="status">Password recovery is currently unavailable. <Link to="/contact" className="text-link">Contact the atelier</Link></p>
      : done ? <p role="status">{reset ? 'Password changed. Sign in again with your new password.'
        : 'If a verified account matches, a reset link will be sent. The link expires in 15 minutes.'}</p>
      : reset && !/^[\w-]{43}$/.test(token) ? <p role="alert">The reset link is incomplete.</p>
      : <form className="account-form" onSubmit={submit}>
        {reset ? <>
          <label>New password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
          <label>Confirm password<input name="confirm" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
          <p className="account-help">Use at least 12 characters. This will sign you out on every device.</p>
        </> : <label>Verified email address<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>}
        {problem && <p role="alert" className="form-error">{problem}</p>}
        <button className="button primary" disabled={busy}>{reset ? 'Change password' : 'Request reset link'}</button>
      </form>}
    {reset && !done && <p><Link to="/account/forgot" className="text-link">Request another link</Link></p>}
    <a className="text-link" href="/account/login">Back to sign in</a>
  </AccountEntry>
}

function AccountSecurity({ onSignedOut }: { onSignedOut: () => void }) {
  const [closure, setClosure] = useState(false)
  const [mode, setMode] = useState<'password' | 'closure'>('password')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    phase1Request<{ closureEnabled: boolean }>('/customer/security', { signal: controller.signal })
      .then(data => setClosure(data.closureEnabled)).catch(() => {})
    return () => controller.abort()
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true); setProblem('')
    try {
      await phase1Request('/customer/' + mode, { method: mode === 'password' ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
      onSignedOut()
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Could not update account security.') }
    finally { setBusy(false) }
  }
  return <section className="account-panel">
    <h2>Account security</h2>
    <form className="account-form" key={mode} onSubmit={submit}>
      <label>Current password<input name="currentPassword" type="password" autoComplete="current-password" minLength={12} maxLength={128} required /></label>
      {mode === 'password' ? <>
        <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        <p className="account-help">Changing your password signs out all devices.</p>
      </> : <>
        <p>Your profile, addresses, saved pieces and fitting details will be retired. The atelier retains historical order and financial records. Download any invoices you need before closing your account.</p>
        <label>Type CLOSE to confirm<input name="confirmation" pattern="CLOSE" required /></label>
      </>}
      {problem && <p role="alert" className="form-error">{problem}</p>}
      <button className="button secondary" disabled={busy} type="submit">{mode === 'password' ? 'Change password' : 'Close my account'}</button>
      {closure && <button className="text-link" disabled={busy} type="button" onClick={() => {
        setProblem(''); setMode(mode === 'password' ? 'closure' : 'password')
      }}>{mode === 'password' ? 'Close account…' : 'Back to password change'}</button>}
    </form>
  </section>
}

function VerifyEmail({ email }: { email: string }) {
  const [state, setState] = useState<'hidden' | 'ready' | 'verified'>('hidden')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    phase1Request<{ enabled: boolean; verified: boolean }>('/customer/email-verification', { signal: controller.signal })
      .then(result => setState(result.verified ? 'verified' : result.enabled ? 'ready' : 'hidden'))
      .catch(() => setState('hidden'))
    return () => controller.abort()
  }, [])
  async function submit(code?: string) {
    setBusy(true)
    setMessage('')
    try {
      await phase1Request('/customer/email-verification', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
      })
      if (code) setState('verified')
      else setMessage('Check your inbox. Your code expires in 15 minutes.')
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : 'Please reconnect and try again.')
    } finally { setBusy(false) }
  }
  if (state === 'hidden') return null
  if (state === 'verified') return <p role="status">Email verified</p>
  return <form className="account-form" onSubmit={event => {
    event.preventDefault()
    void submit(String(new FormData(event.currentTarget).get('code')).trim().toLowerCase())
  }}>
    <h2>Verify your email</h2>
    <p>Confirm {email} so you can reset your password if you forget it.</p>
    <button type="button" className="button secondary" disabled={busy} onClick={() => void submit()}>Send verification code</button>
    <label>12-character code<input name="code" required autoComplete="one-time-code" autoCapitalize="none" pattern="[a-fA-F0-9]{12}" maxLength={12} /></label>
    {message && <p role="status">{message}</p>}
    <button className="button primary" disabled={busy}>Verify email</button>
  </form>
}

function AccountProfile({ customer }: { customer: Customer }) {
  const { signOut, accountError, updateCustomer } = useShop()
  const [profileMessage, setProfileMessage] = useState('')
  const [addresses, setAddresses] = useState<Address[]>([])
  const [address, setAddress] = useState(blankAddress)
  const [addressMessage, setAddressMessage] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void phase1Request<{ items: Address[] }>('/customer/addresses', { signal: controller.signal })
      .then(data => setAddresses(data.items))
      .catch(() => { if (!controller.signal.aborted) setAddressMessage('Saved addresses could not be loaded.') })
    return () => controller.abort()
  }, [customer.id])

  async function refreshAddresses() {
    const data = await phase1Request<{ items: Address[] }>('/customer/addresses')
    setAddresses(data.items)
  }

  async function updateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setProfileMessage('')
    const form = new FormData(event.currentTarget)
    try {
      const updated = await phase1Request<Customer>('/customer/profile', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fullName: form.get('fullName'), phone: form.get('phone') }) })
      updateCustomer(updated)
      setProfileMessage('Your details are saved.')
    } catch { setProfileMessage('Your details could not be saved. Please try again.') }
    finally { setSaving(false) }
  }

  async function addAddress(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setAddressMessage('')
    try {
      await phase1Request<Address>('/customer/addresses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(address) })
      await refreshAddresses()
      setAddress(blankAddress)
      setAddressMessage('Address saved.')
    } catch (error) { setAddressMessage(error instanceof Error ? error.message : 'The address could not be saved.') }
    finally { setSaving(false) }
  }

  async function removeAddress(id: string) {
    setSaving(true)
    setAddressMessage('')
    try {
      await phase1Request(`/customer/addresses/${id}`, { method: 'DELETE' })
      await refreshAddresses()
      setAddressMessage('Address removed.')
    } catch { setAddressMessage('The address could not be removed. Please try again.') }
    finally { setSaving(false) }
  }

  return <div className="customer-account page-width">
    <section className="account-heading">
      <p className="eyebrow">Client account</p><h1>Your <em>account</em></h1>
      <p>Welcome, {customer.fullName.split(' ')[0]}.</p>
      <div className="admin-actions"><Link className="text-link" to="/account/orders">Your orders</Link><Link className="text-link" to="/account/fittings">Your fittings</Link>
      <Link className="text-link" to="/wishlist">Wishlist</Link>
      <button className="text-link" type="button" onClick={() => void signOut()}><LogOut size={15} /> Sign out</button></div>
    </section>
    <div className="account-content">
      <section className="account-panel">
        <VerifyEmail email={customer.email} />
        <h2>Your details</h2>
        <form className="account-form" onSubmit={updateProfile}>
          <label>Full name<input name="fullName" autoComplete="name" minLength={2} maxLength={100} defaultValue={customer.fullName} required /></label>
          <label>Email address<input type="email" value={customer.email} readOnly /></label>
          <label>Phone number<input name="phone" type="tel" autoComplete="tel" maxLength={24} defaultValue={customer.phone} /></label>
          <button className="button secondary" disabled={saving} type="submit">Save details</button>
          {profileMessage && <p role="status" className="form-status">{profileMessage}</p>}
        </form>
      </section>
      <section className="account-panel address-panel">
        <h2>Delivery addresses <span>{addresses.length}/8</span></h2>
        {!addresses.length && <p className="account-help">Save an address here to use it at checkout.</p>}
        {addresses.length > 0 && <div className="saved-addresses">{addresses.map(item => <article key={item.id}>
          <div><strong>{item.recipientName}</strong>{item.isDefault && <small className="default-address">Default</small>}<p>{item.addressLine1}{item.addressLine2 ? ', ' + item.addressLine2 : ''}<br />{item.city}, {item.state} {item.pinCode}<br />{item.phone}</p></div>
          <button type="button" className="text-link" disabled={saving} onClick={() => void removeAddress(item.id)}>Remove</button>
        </article>)}</div>}
        <h3>Add an address</h3>
        <form className="account-form address-form" onSubmit={addAddress}>
          <label>Recipient<input value={address.recipientName} autoComplete="name" required minLength={2} maxLength={100} onChange={event => setAddress({ ...address, recipientName: event.target.value })} /></label>
          <label>Phone<input value={address.phone} type="tel" autoComplete="tel" required minLength={8} maxLength={24} onChange={event => setAddress({ ...address, phone: event.target.value })} /></label>
          <label>Address line 1<input value={address.addressLine1} autoComplete="address-line1" required minLength={3} maxLength={200} onChange={event => setAddress({ ...address, addressLine1: event.target.value })} /></label>
          <label>Address line 2 <span className="form-optional">Optional</span><input value={address.addressLine2} autoComplete="address-line2" maxLength={200} onChange={event => setAddress({ ...address, addressLine2: event.target.value })} /></label>
          <div className="address-grid"><label>City<input value={address.city} autoComplete="address-level2" required minLength={2} maxLength={100} onChange={event => setAddress({ ...address, city: event.target.value })} /></label><label>State<input value={address.state} autoComplete="address-level1" required minLength={2} maxLength={100} onChange={event => setAddress({ ...address, state: event.target.value })} /></label></div>
          <label>PIN code<input value={address.pinCode} inputMode="numeric" autoComplete="postal-code" required pattern="[1-9][0-9]{5}" title="Enter a six-digit Indian PIN code" onChange={event => setAddress({ ...address, pinCode: event.target.value })} /></label>
          <label className="account-checkbox"><input type="checkbox" checked={address.isDefault} onChange={event => setAddress({ ...address, isDefault: event.target.checked })} /> Set as default address</label>
          <button className="button secondary" type="submit" disabled={saving || addresses.length >= 8}>Save address</button>
          {addressMessage && <p role="status" className="form-status">{addressMessage}</p>}
        </form>
      </section>
    </div>
    <AccountSecurity onSignedOut={() => void signOut()} />
    {accountError && <p className="stock-status" role="status">{accountError}</p>}
  </div>
}

export function Account() {
  const { customer, accountLoading } = useShop()
  const { pathname } = useLocation()
  const { content, loading } = useBoutiqueState()
  if (!phase1Enabled) return <EmptyState icon={<UserRound size={30} strokeWidth={1.2} />} title="Client accounts are coming soon"
    description="Your saved details will live here once the account experience is connected." href="/collections" />
  if (pathname === '/account/forgot' || pathname === '/account/reset') return <Recovery key={pathname} reset={pathname === '/account/reset'} />
  if (accountLoading) return <div className="account-loading page-width" role="status">Opening your account…</div>
  if (!customer && pathname === '/account/register') {
    if (loading) return <div className="account-loading page-width" role="status">Checking registration availability…</div>
    if (content?.registrationEnabled !== true) return <AccountEntry>
      <p className="eyebrow">Ladies Collections · Client account</p>
      <h1>{content?.registrationEnabled === false ? 'Registration is currently closed.' : 'Registration is unavailable.'}</h1>
      <p className="account-lede">{content?.registrationEnabled === false
        ? 'You can still sign in if you already have an account.'
        : 'We couldn’t check whether registration is open. Reload the page to try again.'}</p>
      <Link className="button secondary" to="/account/login">Sign in</Link>
    </AccountEntry>
    return <AccountAuth register registrationEnabled />
  }
  if (!customer) return <AccountAuth register={false} registrationEnabled={content?.registrationEnabled === true} />
  return <AccountProfile key={customer.id} customer={customer} />
}
