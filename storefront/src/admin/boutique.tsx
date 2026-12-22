import { Photo } from './photo'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { Coupon, Fitting, Settings } from '../../api/operations/contracts'
import { inr } from '../finance'
import { phase1Request } from '../phase1-api'
import { notice, send } from './shared'

const split = (text: string) => [...new Set(text.split(',').map(value => value.trim()).filter(Boolean))]
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(new Date())
const indiaTime = (value: string | null) => value ? new Date(new Date(value).getTime() + 330 * 60000).toISOString().slice(0, 16) : ''
const instant = (value: string) => new Date(value + ':00+05:30').toISOString()
const displayDate = (value: string) => new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
const title = (value: string) => value.replaceAll('_', ' ').replace(/^[a-z]/, first => first.toUpperCase())
const url = (path: string, params: Record<string, string | number>) => path + '?' + new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]))

function Panel({ label, heading, children }: { label: string; heading: string; children: ReactNode }) {
  return <section className="admin-panel boutique-desk"><header className="admin-section-title"><div><p className="eyebrow">{label}</p><h2>{heading}</h2></div></header>{children}</section>
}

function Field({ label, value, change, type = 'text', min, max, required, multiline, hint }: {
  label: string; value: string | number; change: (value: string) => void; type?: string; min?: number; max?: number; required?: boolean; multiline?: boolean; hint?: string
}) {
  return <label>{label}{hint && <small>{hint}</small>}{multiline ? <textarea rows={3} value={value} required={required} onChange={event => change(event.target.value)} /> :
    <input type={type} value={value} min={min} max={max} required={required ?? type === 'number'} onChange={event => change(event.target.value)} />}</label>
}

function Toggle({ label, value, change }: { label: string; value: boolean; change: (value: boolean) => void }) {
  return <label className="boutique-toggle"><input type="checkbox" checked={value} onChange={event => change(event.target.checked)} />{label}</label>
}

function Save({ working, message, error, label = 'Save changes' }: { working: boolean; message: string; error: string; label?: string }) {
  return <div className="admin-actions"><button type="submit" className="button primary" disabled={working}>{working ? 'Saving…' : label}</button>
    {message && <p role="status">{message}</p>}{error && <p className="admin-alert" role="alert">{error}</p>}</div>
}

function useDesk<T>(path: string) {
  const [data, setData] = useState<T>(), [error, setError] = useState(''), [version, setVersion] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setData(undefined); setError('')
    phase1Request<T>(path, { signal: controller.signal }).then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(problem => { if (!controller.signal.aborted) setError(notice(problem)) })
    return () => controller.abort()
  }, [path, version])
  return { data, error, reload: () => setVersion(value => value + 1) }
}

function Waiting({ error, retry }: { error: string; retry: () => void }) {
  return error ? <p role="alert" className="admin-alert">{error} <button type="button" className="text-link" onClick={retry}>Retry</button></p> : <p role="status">Loading…</p>
}

function useSave() {
  const [working, setWorking] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('')
  async function run(operation: () => Promise<void>, success: string) {
    setWorking(true); setMessage(''); setError('')
    try { await operation(); setMessage(success) } catch (problem) { setError(notice(problem)) } finally { setWorking(false) }
  }
  return { working, message, error, run }
}

function Slugs({ label, values, change }: { label: string; values: string[]; change: (values: string[]) => void }) {
  const [raw, setRaw] = useState(values.join(', '))
  return <Field label={label} hint="Enter slugs separated by commas." value={raw} change={value => { setRaw(value); change(split(value)) }} />
}

function ImageField({ label, asset, change }: { label: string; asset: Settings['business']['logo']; change: (asset: Settings['business']['logo']) => void }) {
  const [alt, setAlt] = useState(asset?.alt ?? '')
  const upload = useSave()
  return <div className="boutique-image-field"><label>{label}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={upload.working} onChange={event => {
    const file = event.target.files?.[0]
    if (file) void upload.run(async () => {
      const { image } = await phase1Request<{ image: string }>('/staff/media', { method: 'POST', body: file, headers: { 'Content-Type': file.type } })
      change({ image, alt: alt || label })
    }, 'Upload ready. Save to publish.')
  }} /></label>
    {asset && <><Photo src={asset.image} alt={asset.alt} /><Field label="Alternative text" required value={asset.alt} change={value => { setAlt(value); change({ ...asset, alt: value }) }} />
      <button type="button" className="text-link" onClick={() => change(null)}>Remove image</button></>}
    {upload.message && <p role="status">{upload.message}</p>}{upload.error && <p role="alert" className="admin-alert">{upload.error}</p>}
  </div>
}

const sections: Settings['editorial']['sections'] = ['campaign', 'collections', 'arrivals', 'craft', 'bespoke', 'promotion']
const defaultCheckout = { deliveryPaise: 0, freeDeliveryAtPaise: null, merchandiseTaxBps: 0, deliveryTaxBps: 0, quoteSeconds: 600, reservationSeconds: 1800 }
const newRegion = { name: '', prefixes: [], deliveryPaise: 0, cod: false }

export function StoreSettingsDesk() {
  const settings = useDesk<Settings>('/staff/store-settings')
  return <Panel label="Boutique operations" heading="Store settings">{settings.data ? <SettingsForm initial={settings.data} reload={settings.reload} /> : <Waiting error={settings.error} retry={settings.reload} />}</Panel>
}

function SettingsForm({ initial, reload }: { initial: Settings; reload: () => void }) {
  const [data, setData] = useState(initial), save = useSave()
  const { business, editorial, policies } = data
  const missing = [
    !business.email.trim() && !business.phone.trim() && 'a contact phone or email',
    !business.privacy.trim() && 'privacy policy',
    !business.terms.trim() && 'terms',
    !business.returns.trim() && 'return instructions',
  ].filter(Boolean)
  const editBusiness = (patch: Partial<Settings['business']>) => setData(current => ({ ...current, business: { ...current.business, ...patch } }))
  const editEditorial = (patch: Partial<Settings['editorial']>) => setData(current => ({ ...current, editorial: { ...current.editorial, ...patch } }))
  const changePolicy = (patch: Partial<Settings['policies']>) => setData({ ...data, policies: { ...policies, ...patch } })
  function move(index: number, direction: number) {
    const updated = [...editorial.sections]
    const [section] = updated.splice(index, 1)
    updated.splice(index + direction, 0, section)
    editEditorial({ sections: updated })
  }
  const strings = [
    ['name', 'Store name'], ['email', 'Contact email'], ['phone', 'Contact phone'], ['address', 'Boutique address'],
    ['hours', 'Opening hours'], ['instagram', 'Instagram URL'], ['facebook', 'Facebook URL'],
  ] as const
  return <form className="staff-fields" onSubmit={event => {
    event.preventDefault()
    void save.run(async () => setData(await phase1Request<Settings>('/staff/store-settings', send(data, 'PUT'))), 'Store settings published.')
  }}>
    <fieldset className="admin-form-panel"><legend>Storefront editorial</legend>
      <div className="admin-form-grid"><Field label="Campaign headline" value={editorial.headline} change={headline => editEditorial({ headline })} />
        <Field label="Announcement" value={editorial.announcement} change={announcement => editEditorial({ announcement })} />
        <Field label="Campaign copy" multiline value={editorial.subtitle} change={subtitle => editEditorial({ subtitle })} />
        <ImageField label="Campaign photograph" asset={editorial.campaign} change={campaign => editEditorial({ campaign })} />
        <div><ImageField label="Phone campaign photograph" asset={editorial.campaignMobile ?? null}
          change={campaignMobile => editEditorial({ campaignMobile })} /><p>Optional portrait crop for small screens.</p></div>
        <Slugs label="Featured collections" values={editorial.featuredCollections} change={featuredCollections => editEditorial({ featuredCollections })} />
        <Slugs label="Featured products" values={editorial.featuredProducts} change={featuredProducts => editEditorial({ featuredProducts })} />
        <Slugs label="New arrivals" values={editorial.newArrivals ?? []} change={newArrivals => editEditorial({ newArrivals })} />
      </div>
      <Toggle label="Add a promotional story" value={!!editorial.promotion} change={on => editEditorial({
        promotion: on ? { headline: '', copy: '', image: null, collection: '' } : null,
        sections: on ? [...new Set([...editorial.sections, 'promotion' as const])] : editorial.sections.filter(section => section !== 'promotion'),
      })} />
      {editorial.promotion && <div className="admin-form-grid">
        <Field label="Promotional headline" required value={editorial.promotion.headline} change={headline => editEditorial({ promotion: { ...editorial.promotion!, headline } })} />
        <Field label="Promotional collection slug" value={editorial.promotion.collection} change={collection => editEditorial({ promotion: { ...editorial.promotion!, collection } })} />
        <Field label="Promotional copy" multiline value={editorial.promotion.copy} change={copy => editEditorial({ promotion: { ...editorial.promotion!, copy } })} />
        <ImageField label="Promotional photograph" asset={editorial.promotion.image} change={image => setData(current => {
          if (!current.editorial.promotion) return current
          return { ...current, editorial: { ...current.editorial, promotion: { ...current.editorial.promotion, image } } }
        })} />
      </div>}
      <p>Visible home sections, in order</p>
      <ol className="boutique-sections">{editorial.sections.map((section, index) => <li key={section}><span>{title(section)}</span>
        <button type="button" className="text-link" disabled={index === 0} aria-label={'Move ' + section + ' up'} onClick={() => move(index, -1)}>Up</button>
        <button type="button" className="text-link" disabled={index === editorial.sections.length - 1} aria-label={'Move ' + section + ' down'} onClick={() => move(index, 1)}>Down</button>
        <button type="button" className="text-link" aria-label={'Hide ' + section} onClick={() => editEditorial({ sections: editorial.sections.filter(item => item !== section) })}>Hide</button></li>)}</ol>
      {sections.filter(section => !editorial.sections.includes(section)).map(section => <button type="button" key={section} className="text-link"
        onClick={() => editEditorial({ sections: [...editorial.sections, section] })}>Show {section}</button>)}
      <p>Related products</p>
      <p>These published, in-stock products appear first on the selected product page. Higher-priced alternatives are suggested automatically.</p>
      {editorial.related.map((item, index) => <div className="admin-form-grid" key={index}>
        <Field label="Product slug" required value={item.product} change={product => editEditorial({ related: editorial.related.map((row, i) => i === index ? { ...row, product } : row) })} />
        <Slugs label="Related product slugs" values={item.items} change={items => editEditorial({ related: editorial.related.map((row, i) => i === index ? { ...row, items } : row) })} />
        <button type="button" className="text-link" onClick={() => editEditorial({ related: editorial.related.filter((_, i) => index !== i) })}>Remove recommendation</button></div>)}
      <button type="button" className="button secondary" onClick={() => editEditorial({ related: [...editorial.related, { product: '', items: [] }] })}>Add a recommendation</button>
    </fieldset>
    <fieldset className="admin-form-panel"><legend>Brand and public policies</legend>
      {missing.length > 0 && <p role="status">Before launch, add {missing.join(', ')}.</p>}
      <p>Customers see the delivery fees and return windows configured below. Use these fields for additional instructions.</p>
      <div className="admin-form-grid">
      {strings.map(([key, label]) => <Field key={key} label={label} value={business[key]} type={key === 'email' ? 'email' : key === 'instagram' || key === 'facebook' ? 'url' : 'text'}
        required={key === 'name'} multiline={key === 'address' || key === 'hours'} change={value => editBusiness({ [key]: value })} />)}
      <Field label="Business description" multiline value={business.description ?? ''} change={description => editBusiness({ description })} />
      <ImageField label="Boutique logo" asset={business.logo} change={logo => editBusiness({ logo })} />
      {(['privacy', 'terms', 'delivery', 'returns'] as const).map(key => <Field key={key} label={title(key) + ' policy'} multiline value={business[key]} change={value => editBusiness({ [key]: value })} />)}
    </div></fieldset>
    <fieldset className="admin-form-panel"><legend>Checkout and tax</legend>
      <Toggle label="Accept new online orders" value={!!data.intakeEnabled} change={enabled => setData({ ...data, intakeEnabled: enabled })} />
      <p>Pausing intake preserves your policies and access to existing orders.</p>
      {!policies.checkout && <button type="button" className="text-link" onClick={() => changePolicy({ checkout: defaultCheckout })}>Configure checkout policy</button>}
      {policies.checkout && <div className="admin-form-grid">
        {([['deliveryPaise', 'Base delivery (paise)'], ['merchandiseTaxBps', 'Merchandise tax (basis points)'], ['deliveryTaxBps', 'Delivery tax (basis points)'],
          ['quoteSeconds', 'Quote lifetime (seconds)'], ['reservationSeconds', 'Reservation lifetime (seconds)']] as const).map(([key, label]) =>
            <Field key={key} label={label} type="number" min={0} value={policies.checkout![key]} change={value => changePolicy({ checkout: { ...policies.checkout!, [key]: Number(value) } })} />)}
        <Field label="Free delivery threshold (paise)" hint="Leave blank to disable." type="number" min={1} required={false} value={policies.checkout.freeDeliveryAtPaise ?? ''}
          change={value => changePolicy({ checkout: { ...policies.checkout!, freeDeliveryAtPaise: value ? Number(value) : null } })} />
      </div>}
      <Toggle label="Enable offline payment recording" value={!!policies.finance} change={enabled => {
        if (policies.checkout) changePolicy({ finance: enabled ? { codEnabled: false, recordingMethods: ['cash'], invoice: null } : null })
      }} />
      {policies.finance && <div className="admin-form-grid">
        <Toggle label="Enable cash on delivery" value={policies.finance.codEnabled} change={codEnabled => changePolicy({ finance: { ...policies.finance!, codEnabled } })} />
        {(['cash', 'bank_transfer', 'other'] as const).map(method => <Toggle key={method} label={title(method)} value={policies.finance!.recordingMethods.includes(method)}
          change={on => changePolicy({ finance: { ...policies.finance!, recordingMethods: on ? [...policies.finance!.recordingMethods, method] : policies.finance!.recordingMethods.filter(value => value !== method) } })} />)}
        <Toggle label="Enable invoice issuance" value={!!policies.finance.invoice} change={enabled =>
          changePolicy({ finance: { ...policies.finance!, invoice: enabled ? { name: business.name, address: [] } : null } })} />
        {policies.finance.invoice && <><Field label="Invoice seller name" value={policies.finance.invoice.name} required change={name =>
          changePolicy({ finance: { ...policies.finance!, invoice: { ...policies.finance!.invoice!, name } } })} />
          <Field label="Invoice seller address" multiline hint="One address line per row." value={policies.finance.invoice.address.join('\n')} change={address =>
            changePolicy({ finance: { ...policies.finance!, invoice: { ...policies.finance!.invoice!, address: address.split('\n') } } })} /></>}
      </div>}
    </fieldset>
    {policies.checkout && <fieldset className="admin-form-panel"><legend>Delivery and aftercare</legend>
      <Toggle label="Enable regional delivery and aftercare rules" value={!!policies.delivery} change={enabled => changePolicy({ delivery: enabled ?
        { regions: [newRegion], excludedPins: [], returnDays: 0, exchangeDays: 0 } : null })} />
      {policies.delivery && <><div className="admin-form-grid">
        <Field label="Cancellation request window (hours)" type="number" min={0} max={720} required={false} hint="Leave blank for the existing eligibility rules." value={policies.cancellationHours ?? ''}
          change={value => changePolicy({ cancellationHours: value ? Number(value) : null })} />
        {(['returnDays', 'exchangeDays'] as const).map(key => <Field key={key} label={key === 'returnDays' ? 'Return window (days)' : 'Exchange window (days)'}
          type="number" min={0} max={90} value={policies.delivery![key]} change={value => changePolicy({ delivery: { ...policies.delivery!, [key]: Number(value) } })} />)}
        <Slugs label="Excluded PIN codes" values={policies.delivery.excludedPins} change={excludedPins => changePolicy({ delivery: { ...policies.delivery!, excludedPins } })} />
      </div>
        {policies.delivery.regions.map((region, index) => {
          const update = (patch: Partial<typeof region>) => changePolicy({ delivery: { ...policies.delivery!, regions: policies.delivery!.regions.map((row, i) => i === index ? { ...row, ...patch } : row) } })
          return <fieldset className="admin-form-panel" key={index}><legend>Region {index + 1}</legend><div className="admin-form-grid">
            <Field label="Region name" value={region.name} required change={name => update({ name })} />
            <Slugs label="PIN prefixes" values={region.prefixes} change={prefixes => update({ prefixes })} />
            <Field label="Delivery charge (paise)" type="number" min={0} value={region.deliveryPaise} change={value => update({ deliveryPaise: Number(value) })} />
            <Toggle label="Eligible for cash on delivery" value={region.cod} change={cod => update({ cod })} />
          </div><button type="button" className="text-link" disabled={policies.delivery!.regions.length === 1} onClick={() =>
            changePolicy({ delivery: { ...policies.delivery!, regions: policies.delivery!.regions.filter((_, i) => i !== index) } })}>Remove region</button></fieldset>
        })}
        <button type="button" className="button secondary" onClick={() => changePolicy({ delivery: { ...policies.delivery!, regions: [...policies.delivery!.regions, newRegion] } })}>Add delivery region</button>
      </>}
    </fieldset>}
    <fieldset className="admin-form-panel"><legend>Fitting availability</legend><div className="admin-form-grid">
      {([['startHour', 'Opening hour IST', 0, 23], ['endHour', 'Closing hour IST', 1, 24], ['leadDays', 'Estimated lead time (days)', 1, 365]] as const).map(([key, label, min, max]) =>
        <Field key={key} label={label} type="number" value={policies.fitting[key]} min={min} max={max} change={value => changePolicy({ fitting: { ...policies.fitting, [key]: Number(value) } })} />)}
      <label>Slot duration<select value={policies.fitting.slotMinutes} onChange={event => changePolicy({ fitting: { ...policies.fitting, slotMinutes: Number(event.target.value) as 30 | 60 } })}><option value="30">30 minutes</option><option value="60">60 minutes</option></select></label>
      {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => <Toggle key={day} label={day} value={policies.fitting.days.includes(index)}
        change={enabled => changePolicy({ fitting: { ...policies.fitting, days: enabled ? [...policies.fitting.days, index] : policies.fitting.days.filter(value => value !== index) } })} />)}
    </div></fieldset>
    <Save {...save} label="Publish store settings" /><button className="text-link" type="button" onClick={reload}>Reload saved settings</button>
  </form>
}

type CouponRow = { id: string; code: string; rules: Omit<Coupon, 'id' | 'code'>; active: boolean; used: number }

export function PromotionsDesk() {
  const list = useDesk<{ items: CouponRow[] }>('/staff/promotions')
  const [selected, setSelected] = useState<Coupon | null>(null)
  return <Panel label="Merchandising" heading="Promotions"><p>Coupons apply once per email. Sale variants retain their sale price.</p>
    <button type="button" className="button secondary" onClick={() => {
      const now = Date.now()
      setSelected({ code: '', kind: 'fixed', value: 0, minimumPaise: 0, active: false, limit: 1, products: [], collections: [],
        startsAt: new Date(now).toISOString(), endsAt: new Date(now + 86400000 * 7).toISOString() })
    }}>New coupon</button>
    {selected && <CouponForm key={selected.id ?? 'new'} initial={selected} close={() => setSelected(null)} saved={() => { list.reload(); setSelected(null) }} />}
    {list.data ? <Rows columns={['Code', 'State', 'Redemptions', '']} empty="No coupons yet." rows={list.data.items.map(row => [
      row.code, row.active ? 'Enabled' : 'Disabled', row.used + ' / ' + row.rules.limit,
      <button type="button" className="text-link" onClick={() => setSelected({ ...row.rules, id: row.id, code: row.code, active: row.active })} aria-label={'Edit ' + row.code}>Edit</button>,
    ])} /> : <Waiting error={list.error} retry={list.reload} />}
  </Panel>
}

function CouponForm({ initial, close, saved }: { initial: Coupon; close: () => void; saved: () => void }) {
  const [data, setData] = useState(initial), save = useSave()
  const edit = (patch: Partial<Coupon>) => setData({ ...data, ...patch })
  return <form className="staff-fields" onSubmit={event => { event.preventDefault(); void save.run(async () => {
    await phase1Request('/staff/promotions', send(data, 'PUT')); saved()
  }, 'Coupon saved.') }}>
    <fieldset className="admin-form-panel"><legend>{initial.id ? 'Edit coupon' : 'Create a coupon'}</legend>
      <div className="admin-form-grid">
        <Field label="Coupon code" required value={data.code} change={code => edit({ code: code.toUpperCase() })} />
        <label>Discount type<select value={data.kind} onChange={event => edit({ kind: event.target.value as Coupon['kind'] })}><option value="fixed">Fixed amount</option><option value="percentage">Percentage</option></select></label>
        <Field label={data.kind === 'fixed' ? 'Discount amount (paise)' : 'Discount rate (basis points)'} hint={data.kind === 'percentage' ? '1% is 100 basis points.' : undefined}
          type="number" min={1} max={data.kind === 'percentage' ? 10000 : undefined} value={data.value} change={value => edit({ value: Number(value) })} />
        <Field label="Minimum qualifying spend (paise)" type="number" min={0} value={data.minimumPaise} change={value => edit({ minimumPaise: Number(value) })} />
        <Field label="Valid from (IST)" type="datetime-local" required value={indiaTime(data.startsAt)} change={value => { if (value) edit({ startsAt: instant(value) }) }} />
        <Field label="Valid until (IST)" type="datetime-local" required value={indiaTime(data.endsAt)} change={value => { if (value) edit({ endsAt: instant(value) }) }} />
        <Field label="Total redemptions allowed" type="number" min={1} max={100000} value={data.limit} change={value => edit({ limit: Number(value) })} />
        <Toggle label="Enable this coupon" value={data.active} change={active => edit({ active })} />
        <Slugs label="Eligible products" values={data.products} change={products => edit({ products })} />
        <Slugs label="Eligible collections" values={data.collections} change={collections => edit({ collections })} />
      </div>
      <p>When both eligibility lists are empty, the coupon applies to all regular-price merchandise.</p>
      <Save {...save} label="Save coupon" /><button type="button" className="text-link" onClick={close}>Close editor</button>
    </fieldset>
  </form>
}

function Rows({ columns, rows, empty }: { columns: string[]; rows: ReactNode[][]; empty: string }) {
  if (!rows.length) return <p className="boutique-empty">{empty}</p>
  return <div className="boutique-scroll" tabIndex={0} role="region" aria-label={columns.filter(Boolean).join(', ')}><table className="boutique-table" role="table">
    <thead role="rowgroup"><tr role="row">{columns.map((column, index) => <th scope="col" role="columnheader" key={index}>{column || <span className="sr-only">Action</span>}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map((row, index) => <tr role="row" key={index}>{row.map((cell, i) => <td role="cell" key={i}>
      {columns[i] && <span className="boutique-cell-label" aria-hidden="true">{columns[i]}</span>}<span>{cell}</span></td>)}</tr>)}</tbody></table></div>
}

function PageNav({ offset, next, change }: { offset: number; next: number | null; change: (value: number) => void }) {
  return <nav className="boutique-pagination" aria-label="Results pages">
    <button type="button" className="text-link" disabled={!offset} onClick={() => change(Math.max(0, offset - 25))}>Previous page</button>
    <span>Page {Math.floor(offset / 25) + 1}</span>
    <button type="button" className="text-link" disabled={next === null} onClick={() => { if (next !== null) change(next) }}>Next page</button>
  </nav>
}

function Search({ label, search }: { label: string; search: (value: string) => void }) {
  return <form role="search" className="boutique-filters staff-fields" onSubmit={event => {
    event.preventDefault(); search(String(new FormData(event.currentTarget).get('search')).trim())
  }}><label>{label}<input name="search" type="search" maxLength={120} /></label><button className="button secondary" type="submit">Search</button></form>
}

type Person = { id: string; name: string; email: string; phone: string | null; createdAt: string }
type Directory = { items: (Person & { orders: number; lifetimePaise: number })[]; next: number | null }
type History = { profile: Person; orders: { reference: string; status: string; createdAt: string; totalPaise: number; netPaise: number; collectedPaise: number; refundPaise: number;
  returns: number; exchanges: number }[]; next: number | null }

export function CustomersDesk() {
  const [offset, setOffset] = useState(0), [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [selected, setSelected] = useState('')
  const list = useDesk<Directory>(url('/staff/customer-directory', { offset, search, filter }))
  return <Panel label="Client relations" heading="Customer directory">
    <div className="admin-inline"><Search label="Name, email or phone" search={value => { setSearch(value); setOffset(0) }} />
      <label className="boutique-select">Purchase history<select value={filter} onChange={event => { setFilter(event.target.value); setOffset(0) }}>
        <option value="all">All customers</option><option value="buyers">Has orders</option><option value="new">No orders</option></select></label>
      <a className="text-link" href={url('/api/v1/staff/customer-directory', { search, filter, offset, format: 'csv' })}>Export up to 1,000 rows from this page</a></div>
    {list.data ? <><Rows columns={['Name', 'Email', 'Phone', 'Orders', 'Lifetime net collected', '']} empty="No customers match this search."
      rows={list.data.items.map(person => [person.name, person.email, person.phone ?? '—', person.orders, inr(person.lifetimePaise),
        <button type="button" className="text-link" aria-label={'View ' + person.name} onClick={() => setSelected(person.id)}>View</button>])} />
      <PageNav offset={offset} next={list.data.next} change={setOffset} /></> : <Waiting error={list.error} retry={list.reload} />}
    {selected && <CustomerHistory key={selected} id={selected} close={() => setSelected('')} />}
  </Panel>
}

function CustomerHistory({ id, close }: { id: string; close: () => void }) {
  const [offset, setOffset] = useState(0)
  const history = useDesk<History>(url('/staff/customer-directory/' + id, { offset }))
  return <section className="admin-form-panel"><div className="admin-inline"><h3>{history.data?.profile.name ?? 'Customer details'}</h3>
    <button type="button" className="text-link" onClick={close}>Close customer details</button></div>
    {history.data ? <><p>{history.data.profile.email} · {history.data.profile.phone || 'No phone added'}</p>
      <p>Joined {displayDate(history.data.profile.createdAt)}</p>
      <Rows columns={['Reference', 'Status', 'Placed', 'Order total', 'Payments', 'Refunds', 'Net collected', 'Returns', 'Exchanges']} empty="This customer has no orders."
        rows={history.data.orders.map(order => [order.reference, title(order.status), displayDate(order.createdAt),
          inr(order.totalPaise), inr(order.collectedPaise), inr(order.refundPaise), inr(order.netPaise), order.returns, order.exchanges])} />
      <PageNav offset={offset} next={history.data.next} change={setOffset} /></> : <Waiting error={history.error} retry={history.reload} />}
  </section>
}

const transitions: Record<Fitting['status'], Fitting['status'][]> = {
  requested: ['confirmed', 'cancelled'], confirmed: ['confirmed', 'in_progress', 'cancelled'],
  in_progress: ['in_progress', 'ready', 'cancelled'], ready: ['ready', 'completed', 'cancelled'], completed: [], cancelled: [],
}

export function FittingsDesk() {
  const [offset, setOffset] = useState(0), [search, setSearch] = useState(''), [selected, setSelected] = useState('')
  const list = useDesk<{ items: Fitting[]; next: number | null }>(url('/staff/fittings', { offset, search }))
  const request = list.data?.items.find(item => item.id === selected)
  return <Panel label="Made to measure" heading="Fittings">
    <Search label="Client name or fitting status" search={value => { setSearch(value); setOffset(0); setSelected('') }} />
    {list.data ? <><Rows columns={['Client', 'Occasion', 'Preferred date', 'Status', 'Appointment (IST)', '']} empty="No fitting requests match."
      rows={list.data.items.map(entry => [entry.name, entry.occasion, entry.date, title(entry.status), entry.slot ? displayDate(entry.slot) : 'Awaiting appointment',
        <button type="button" className="text-link" aria-label={'Review fitting for ' + entry.name} onClick={() => setSelected(entry.id)}>Review</button>])} />
      <PageNav offset={offset} next={list.data.next} change={setOffset} /></> : <Waiting error={list.error} retry={list.reload} />}
    {request && <FittingEditor key={request.id + request.revision} entry={request} saved={list.reload} close={() => setSelected('')} />}
  </Panel>
}

function FittingEditor({ entry, saved, close }: { entry: Fitting; saved: () => void; close: () => void }) {
  const [status, setStatus] = useState(transitions[entry.status][0]), [slot, setSlot] = useState(indiaTime(entry.slot))
  const [estimate, setEstimate] = useState(entry.expectedDate ?? ''), [note, setNote] = useState('')
  const save = useSave()
  return <section className="admin-form-panel"><div className="admin-inline"><h3>{entry.name}</h3>
    <button type="button" className="text-link" onClick={close}>Close fitting details</button></div>
    <p>{entry.occasion} · {entry.phone}</p><p>{entry.requirements}</p>
    <dl className="boutique-measurements">{Object.entries(entry.measurements).map(([label, value]) =>
      <div key={label}><dt>{title(label)}</dt><dd>{value === null ? 'Not supplied' : value + ' cm'}</dd></div>)}</dl>
    {!status ? <p>{title(entry.status)}</p> : <form className="staff-fields" onSubmit={event => {
      event.preventDefault()
      void save.run(async () => {
        await phase1Request('/staff/fittings/' + entry.id, send({ revision: entry.revision, status,
          slot: status === 'confirmed' && slot ? instant(slot) : null, expectedDate: estimate || null, note }, 'PUT'))
        saved()
      }, 'Fitting updated.')
    }}><div className="admin-form-grid">
      <label>Update fitting status<select value={status} onChange={event => setStatus(event.target.value as Fitting['status'])}>
        {transitions[entry.status].map(value => <option key={value} value={value}>{value === 'confirmed' && entry.slot ? 'Reschedule appointment' : title(value)}</option>)}</select></label>
      {status === 'confirmed' && <Field label="Appointment date and time (IST)" type="datetime-local" required value={slot} change={setSlot} />}
      <Field label="Expected completion date" type="date" value={estimate} change={setEstimate} />
      <Field label="Internal audit note" required value={note} change={setNote} />
    </div><Save {...save} label="Update fitting" /></form>}
  </section>
}

type Ranking = { product?: string; collection?: string; variant?: string; units: number; bookedMerchandisePaise: number }
type Growth = { orders: number; salesOrders: number; grossPaise: number; discountPaise: number; netPaise: number; averagePaise: number; collectionsPaise: number;
  refundsPaise: number; outstandingPaise: number; refundDuePaise: number; cancelled: number; returns: number; exchanges: number; returningCustomers: number; newCustomers: number;
  trend: { day: string; orders: number; grossPaise: number; discountPaise: number; netPaise: number }[]; ranked: Ranking[]; products: Ranking[]; collections: Ranking[];
  inventory: { code: string; available: number; threshold: number }[]; movements: { kind: string; operations: number; units: number }[] }

export function GrowthDesk() {
  const [dates, setDates] = useState(() => ({ start: today().slice(0, 8) + '01', end: today() }))
  const report = useDesk<Growth>(url('/staff/growth-report', dates))
  const value = report.data
  const rate = (count: number) => value?.orders ? new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 }).format(count / value.orders) : '0%'
  const range = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const fields = new FormData(event.currentTarget)
    setDates({ start: String(fields.get('start')), end: String(fields.get('end')) })
  }
  return <Panel label="Business performance" heading="Growth reports">
    <form className="boutique-filters staff-fields" onSubmit={range}><label>From (IST)<input type="date" name="start" defaultValue={dates.start} required /></label>
      <label>Through (IST)<input type="date" name="end" defaultValue={dates.end} required /></label>
      <button type="submit" className="button secondary">Apply dates</button>
      {value && <a className="text-link" href={url('/api/v1/staff/growth-report', { ...dates, format: 'csv' })}>Export report</a>}</form>
    {value ? <>
      <p>Sales describe orders placed in the selected range. Collections and refunds use ledger posting dates. Outstanding balances and stock reflect the current position.</p>
      <dl className="boutique-metrics">{([
        ['Orders placed', value.orders], ['Confirmed or processing', value.salesOrders], ['Gross booked', inr(value.grossPaise)],
        ['Coupon discounts', inr(value.discountPaise)], ['Net booked', inr(value.netPaise)], ['Average order value', inr(value.averagePaise)], ['Net collections posted', inr(value.collectionsPaise)],
        ['Net refunds posted', inr(value.refundsPaise)], ['Outstanding now', inr(value.outstandingPaise)], ['Refunds due now', inr(value.refundDuePaise)],
        ['Orders with cancellations', value.cancelled + ' · ' + rate(value.cancelled)], ['Orders with inspected returns', value.returns + ' · ' + rate(value.returns)], ['Orders with completed exchanges', value.exchanges + ' · ' + rate(value.exchanges)],
        ['First-time buyers', value.newCustomers], ['Returning buyers', value.returningCustomers],
      ] as const).map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{amount}</dd></div>)}</dl>
      <h3>Daily sales</h3><Rows columns={['Date', 'Sales orders', 'Gross booked', 'Coupon discounts', 'Net booked']} empty="No confirmed sales in this period."
        rows={value.trend.map(row => [row.day, row.orders, inr(row.grossPaise), inr(row.discountPaise), inr(row.netPaise)])} />
      {([['Products', 'product', value.products], ['Collections', 'collection', value.collections], ['Variants', 'variant', value.ranked]] as const).map(([label, key, items]) =>
        <section key={key}><h3>{label}</h3><Rows columns={[label, 'Net units', 'Booked merchandise']} empty="No qualifying merchandise."
          rows={items.map(row => [row[key], row.units, inr(row.bookedMerchandisePaise)])} /></section>)}
      <h3>Low online stock</h3><Rows columns={['SKU', 'Available', 'Threshold']} empty="No variants below their threshold."
        rows={value.inventory.map(row => [row.code, row.available, row.threshold])} />
      <h3>Stock movements</h3><Rows columns={['Type', 'Operations', 'Physical unit change']} empty="No recorded movements in this range."
        rows={value.movements.map(row => [title(row.kind), row.operations, row.units])} />
    </> : <Waiting error={report.error} retry={report.reload} />}
  </Panel>
}
