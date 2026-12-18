import { useEffect, useState, type FormEvent } from 'react'
import { phase1Request } from '../phase1-api'
import { notice, send } from './shared'
type Piece = {
  barcode: string
  state: string
  shipment_id: string | null
  scanned_at: string | null
  case_id: string | null
  disposition: string | null
}
export function Scan({
  reference,
  shipmentId,
  caseId,
}: {
  reference: string
  shipmentId?: string
  caseId?: string
}) {
  const [pieces, setPieces] = useState<Piece[]>([])
  const [revision, update] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const c = new AbortController()
    phase1Request<{ items: Piece[] }>('/staff/billing/orders/' + reference + '/pieces', { signal: c.signal })
      .then((r) => {
        if (!c.signal.aborted) setPieces(r.items)
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(notice(e))
      })
    return () => c.abort()
  }, [reference, shipmentId, caseId, revision])
  async function scan(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = e.currentTarget
    const data = new FormData(form)
    const barcode = String(data.get('barcode')).trim().toUpperCase()
    setBusy(true)
    setError('')
    try {
      await phase1Request(
        '/staff/billing/' + (caseId ? 'inspection' : 'scan'),
        send(caseId ? { barcode, caseId, disposition: data.get('disposition') } : { barcode, shipmentId }),
      )
      form.reset()
      update((v) => v + 1)
      form.querySelector('input')?.focus()
    } catch (e) {
      setError(notice(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="admin-form-panel">
      <h4>{caseId ? 'Inspect returned labels' : shipmentId ? 'Scan before dispatch' : 'Physical pieces'}</h4>
      {pieces
        .filter((p) => !shipmentId || p.shipment_id === shipmentId)
        .map((p, i) => (
          <p key={i}>
            {p.barcode} · {p.disposition ?? (p.scanned_at && p.state === 'allocated' ? 'Scanned' : p.state)}
          </p>
        ))}
      {(caseId || shipmentId) && (
        <form onSubmit={scan} className="admin-actions">
          <label>
            Scan barcode
            <input name="barcode" autoComplete="off" required />
          </label>
          {caseId && (
            <label>
              Disposition
              <select name="disposition" required defaultValue="">
                <option value="">Inspect piece</option>
                <option value="sellable">Sellable</option>
                <option value="damaged">Damaged</option>
                <option value="non_sellable">Non-sellable</option>
              </select>
            </label>
          )}
          <button className="button secondary" disabled={busy}>
            {caseId ? 'Record inspection' : 'Verify barcode'}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
