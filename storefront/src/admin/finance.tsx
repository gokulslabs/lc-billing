import { useEffect, useState, type FormEvent } from 'react'
import type { EntryInput, FinanceReport, StaffFinance } from '../../api/finance/contracts'
import { InvoiceDownload, inr } from '../finance'
import { dateLabel, feedback, jsonPost, type StaffOrder } from '../orders'
import { ApiError, phase1Request } from '../phase1-api'

const methodLabels: Record<StaffFinance['methods'][number], string> = {
  cash: 'Cash', bank_transfer: 'Bank transfer', other: 'Other offline method',
}
const kindLabels = { payment: 'Payment recorded', refund: 'Refund recorded', reversal: 'Record reversed' }

function parsePaise(input: string) {
  if (!/^\d{1,14}(\.\d{1,2})?$/.test(input)) throw new Error('Enter a rupee amount with up to two decimal places.')
  const [whole, fraction = ''] = input.split('.')
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (paise <= 0n || paise > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Enter a valid amount greater than zero.')
  return Number(paise)
}

export function OrderFinance({ order, onChange }: { order: StaffOrder; onChange: () => Promise<void> }) {
  const path = '/staff/orders/' + order.reference
  const [data, setData] = useState<StaffFinance>()
  const [action, setAction] = useState<'payment' | 'refund'>('payment')
  const [target, setTarget] = useState<string>()
  const [revision, setRevision] = useState(0)
  const [pending, setPending] = useState<EntryInput>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void phase1Request<StaffFinance>(path + '/finance', { signal: controller.signal }).then(setData)
      .catch(error => { if (!controller.signal.aborted) setProblem(feedback(error)) })
    return () => controller.abort()
  }, [path, revision])

  async function record(command: EntryInput, form?: HTMLFormElement) {
    setBusy(true)
    setProblem('')
    setNotice('')
    setPending(command)
    try {
      await phase1Request(path + '/finance', jsonPost(command))
      setPending(undefined)
      setTarget(undefined)
      form?.reset()
      setRevision(value => value + 1)
      setNotice('Financial record saved.')
      await onChange()
    } catch (error) {
      if (error instanceof ApiError && [400, 401, 403, 404, 409].includes(error.status)) {
        setPending(undefined)
        setRevision(value => value + 1)
        await onChange()
      }
      setProblem(feedback(error))
    } finally { setBusy(false) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    try {
      const reason = String(fields.get('reason')).trim()
      if (reason.length < 3) throw new Error('Enter a reason with at least three characters.')
      const operationId = crypto.randomUUID()
      const command: EntryInput = target ? { kind: 'reversal', reversesId: target, operationId, reason }
        : { kind: selectedAction, operationId, reason, amountPaise: parsePaise(String(fields.get('amount')).trim()),
          method: String(fields.get('method')) as StaffFinance['methods'][number], recordReference: String(fields.get('recordReference')).trim().toUpperCase() }
      await record(command, event.currentTarget)
    } catch (error) { setProblem(feedback(error)) }
  }

  async function invoice() {
    setBusy(true)
    setProblem('')
    setNotice('')
    try {
      await phase1Request(path + '/invoice', { method: 'POST' })
      setNotice('Invoice issued.')
      await onChange()
    } catch (error) { setProblem(feedback(error)) }
    finally { setBusy(false) }
  }

  const canReceive = ['confirmed', 'processing'].includes(order.status) && order.finance.outstandingPaise > 0
  const canRefund = order.finance.netPaise > 0
  const selectedAction = canReceive && (action === 'payment' || !canRefund) ? 'payment' : 'refund'
  const reversed = new Set(data?.entries.flatMap(entry => entry.reversesId ? [entry.reversesId] : []))
  const reversing = data?.entries.find(entry => entry.id === target)
  return <section className="admin-finance" aria-labelledby="finance-heading">
    <div className="admin-section-title"><div><h3 id="finance-heading">Payments &amp; invoices</h3>
      <p>Record money already received or returned outside the storefront.</p></div>
      <button className="text-link" type="button" disabled={busy} onClick={() => {
        setProblem(''); setRevision(value => value + 1); void onChange()
      }}>Refresh finance</button></div>
    {problem && <p className="admin-alert" role="alert">{problem}</p>}
    {notice && <p role="status">{notice}</p>}
    {pending && <p>Check the result by retrying the same operation. <button type="button" className="text-link" disabled={busy}
      onClick={() => void record(pending)}>Retry financial record</button></p>}
    {order.invoiceNumber ? <InvoiceDownload path={path + '/invoice'} number={order.invoiceNumber} sample={order.invoiceSample} />
      : data?.invoiceEnabled && ['confirmed', 'processing'].includes(order.status) && <button className="button secondary" type="button"
        disabled={busy} onClick={() => void invoice()}>Issue invoice</button>}
    {data?.methods.length ? <>
      {(canReceive || canRefund || reversing) && <form className="admin-form-panel" onSubmit={submit} key={target ?? 'money'}>
        <fieldset className="finance-fields" disabled={busy || !!pending}>
          <legend>{reversing ? `Reverse ${reversing.recordReference} · ${inr(reversing.amountPaise)}` : 'Manual financial record'}</legend>
          {reversing ? <p>The original record stays in the ledger. This correction changes the recorded balance.</p> : <>
            <div className="finance-grid">
              <label>Record type<select value={selectedAction} onChange={event => setAction(event.target.value === 'refund' ? 'refund' : 'payment')}>
                {canReceive && <option value="payment">Payment</option>}{canRefund && <option value="refund">Refund</option>}
              </select></label>
              <label>Amount in rupees<input key={selectedAction} name="amount" inputMode="decimal" placeholder="0.00" required maxLength={17} /></label>
              <label>Recorded method<select key={selectedAction} name="method" required>{data.methods.map(method => <option value={method} key={method}>{methodLabels[method]}</option>)}</select></label>
              <label>Manual reference<input key={selectedAction} name="recordReference" required minLength={3} maxLength={80} autoComplete="off" /></label>
            </div>
          </>}
          <label>Reason or note<input key={target ?? selectedAction} name="reason" required minLength={3} maxLength={300} /></label>
          <div className="admin-actions">
            <button className="button primary" type="submit">{reversing ? 'Record reversal' : selectedAction === 'refund' ? 'Record refund' : 'Record payment'}</button>
            {reversing && <button type="button" className="text-link" onClick={() => setTarget(undefined)}>Keep original entry</button>}
          </div>
        </fieldset>
      </form>}
    </> : data && <p>Manual recording is disabled.</p>}
    {data ? <div><h4>Financial history</h4>
      {data.entries.length ? <ol className="finance-history">{data.entries.map(entry => <li key={entry.id}>
        <div><strong>{kindLabels[entry.kind]} · {inr(entry.amountPaise)}</strong>
          {reversed.has(entry.id) && <span> · Reversed</span>}
          <small>{dateLabel(entry.recordedAt)} · {entry.staffEmail}</small>
          {entry.method && <small>{methodLabels[entry.method]} · {entry.recordReference}</small>}
          {entry.reversesId && <small>Reversed {data.entries.find(original => original.id === entry.reversesId)?.recordReference ?? entry.reversesId}</small>}
          <small>{entry.reason}</small>
        </div>
        {entry.kind !== 'reversal' && !reversed.has(entry.id) && data.methods.length > 0 && <button className="text-link"
          type="button" disabled={busy || !!pending} onClick={() => { setTarget(entry.id); setNotice(''); setProblem('') }}>Reverse {entry.recordReference}</button>}
      </li>)}</ol> : <p>No manual payments, refunds or corrections recorded.</p>}
    </div> : !problem && <p role="status">Loading financial history…</p>}
  </section>
}

const indiaDate = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short' }).format(new Date())
export function FinanceDesk() {
  const [today] = useState(indiaDate)
  const [report, setReport] = useState<FinanceReport>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const query = new URLSearchParams({ start: String(fields.get('start')), end: String(fields.get('end')) })
    setBusy(true)
    setProblem('')
    setReport(undefined)
    try { setReport(await phase1Request<FinanceReport>('/staff/finance/report?' + query)) }
    catch (error) { setProblem(feedback(error)) }
    finally { setBusy(false) }
  }
  return <section className="admin-finance">
    <div className="admin-section-title"><div><h2>Finance</h2><p>Operational sales and manual money records. Dates use India Standard Time.</p></div></div>
    <form className="admin-form-panel" onSubmit={load}><div className="finance-grid">
      <label>From<input name="start" type="date" required defaultValue={today.slice(0, 8) + '01'} /></label>
      <label>To<input name="end" type="date" required defaultValue={today} /></label>
    </div><button className="button primary" type="submit" disabled={busy}>{busy ? 'Loading report…' : 'Run report'}</button></form>
    {problem && <p role="alert" className="admin-alert">{problem}</p>}
    {report && <div aria-live="polite">
      <h3>{report.start} to {report.end}</h3>
      <p>Sales use order creation dates. Collections, refunds and corrections use ledger recording dates.</p>
      <dl className="totals">
        <div><dt>Sales · {report.salesCount} confirmed or processing orders</dt><dd>{inr(report.salesPaise)}</dd></div>
        <div><dt>Collections after corrections</dt><dd>{inr(report.collectionsPaise)}</dd></div>
        <div><dt>Refunds after corrections</dt><dd>{inr(report.refundsPaise)}</dd></div>
      </dl>
      <h3>Current balances across all orders</h3>
      <dl className="totals">
        <div><dt>Outstanding on confirmed and processing orders</dt><dd>{inr(report.outstandingPaise)}</dd></div>
        <div><dt>Refunds due across all orders</dt><dd>{inr(report.refundDuePaise)}</dd></div>
      </dl>
    </div>}
  </section>
}
