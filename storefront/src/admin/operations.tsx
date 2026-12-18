import { lazy, Suspense, useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { phase1Request } from '../phase1-api'
import { notice, send } from './shared'


const Onboarding = lazy(() => import('./onboarding'))

export function ImportsDesk({ refresh, owner }: { refresh: () => void; owner: string }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [cleanup, setCleanup] = useState<{ candidates: number; removed: number; failed: number }>()
  const [integrity, setIntegrity] = useState<{ checked: number; missing: { id: string; variants: string[] }[]; next: string | null }>()
  async function checkImages(after?: string) {
    setBusy(true); setError('')
    try {
      setIntegrity(await phase1Request('/staff/media/integrity' + (after ? '?' + new URLSearchParams({ after }) : '')))
    } catch (error) { setError(notice(error)) }
    finally { setBusy(false) }
  }
  const [cleanupReview, setCleanupReview] = useState(false)
  async function clearOrphans(dryRun: boolean) {
    setBusy(true)
    setError('')
    try {
      setCleanup(await phase1Request('/staff/media/cleanup', send({ dryRun })))
      setCleanupReview(dryRun)
    } catch (error) {
      setError(notice(error))
    } finally {
      setBusy(false)
    }
  }
  return <>
    <div className="admin-section-title"><div><h2>Catalog files</h2><p>Preview an import before saving a batch.</p></div>
      <a className="button secondary" href="/api/v1/staff/catalog/export" download><Download size={16} /> Export catalog</a></div>
    <Suspense fallback={<p role="status">Loading workbook tools…</p>}><Onboarding owner={owner} refresh={refresh} /></Suspense>
    {error && <p role="alert" className="admin-alert">{error}</p>}
    <div className="admin-form-panel">
      <h3>Media integrity</h3>
      <button type="button" className="button secondary" disabled={busy} onClick={() => void checkImages()}>Check uploaded images</button>
      {integrity && <p role="status">Checked {integrity.checked} images on this page. {integrity.missing.length} incomplete.</p>}
      {integrity?.missing.length ? <ul>{integrity.missing.map(item => <li key={item.id}>{item.id} · Restore {item.variants.join(' and ')} WebP</li>)}</ul> : null}
      {integrity?.next && <button type="button" className="text-link" disabled={busy} onClick={() => void checkImages(integrity.next!)}>Check next images</button>}
    </div>
    <div className="admin-form-panel">
      <h3>Media cleanup</h3><p>Uploaded images older than 24 hours are eligible only when no catalog record references them.</p>
      {cleanup && <p role="status">{cleanup.candidates} eligible · {cleanup.removed} removed · {cleanup.failed} failed</p>}
      <div className="admin-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => void clearOrphans(true)}>Preview cleanup</button>
        {cleanupReview && !!cleanup?.candidates && <button type="button" className="button secondary" disabled={busy} onClick={() => {
          if (window.confirm('Remove unreferenced images older than 24 hours?')) void clearOrphans(false)
        }}>Remove orphan images</button>}
      </div>
    </div>
  </>
}

export function AuditDesk() {
  type Event = { id: string; action: string; actorId: string; entityId: string; createdAt: string }
  const [boutique, setBoutique] = useState<(Event & { subject: string; note: string })[]>()
  const [events, setEvents] = useState<Event[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    phase1Request<{ items: Event[] }>('/staff/catalog/audit', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setEvents(result.items) })
      .catch(error => { if (!controller.signal.aborted) setError(notice(error)) })
    phase1Request<{ items: (Event & { subject: string; note: string })[] }>('/staff/operations-audit', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setBoutique(result.items) })
      .catch(problem => { if (!controller.signal.aborted) setError(notice(problem)) })
    return () => controller.abort()
  }, [])
  return <><div className="admin-section-title"><div><h2>Audit history</h2><p>Recent product, taxonomy and media changes.</p></div></div>
    {error && <p className="admin-alert" role="alert">{error}</p>}
    <ul className="staff-movements">{events?.map(event => <li key={event.id}>
      <strong>{event.action.replace(/[._]/g, ' ')}</strong><span>{event.entityId}</span>
      <small>{new Date(event.createdAt).toLocaleString('en-IN')} · {event.actorId}</small>
    </li>)}</ul>
    {!error && !events?.length && <p>{events ? 'No catalog activity yet.' : 'Loading audit history…'}</p>}
    <div className="admin-section-title"><h2>Boutique operations</h2></div>
    <ul className="staff-movements">{boutique?.map(event => <li key={event.id}>
      <strong>{event.action.replace(/[._]/g, ' ')}</strong><span>{event.subject} · {event.note}</span>
      <small>{new Date(event.createdAt).toLocaleString('en-IN')} · {event.actorId}</small>
    </li>)}</ul>
    {!error && !boutique?.length && <p>{boutique ? 'No boutique activity yet.' : 'Loading boutique history…'}</p>}
  </>
}
