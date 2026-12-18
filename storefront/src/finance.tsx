import {apiRequest} from './phase1-api'
import { useState } from 'react'
import type { OrderSummary } from '../api/orders/contracts'

const grouping = new Intl.NumberFormat('en-IN')
export function inr(paise: number) {
  const value = BigInt(Math.abs(paise))
  return `${paise < 0 ? '−' : ''}₹${grouping.format(value / 100n)}.${String(value % 100n).padStart(2, '0')}`
}
export const paymentLabel: Record<OrderSummary['paymentState'], string> = {
  unpaid: 'unpaid', partially_paid: 'partially paid', paid: 'paid', partially_refunded: 'partially refunded', refunded: 'refunded',
}
export const paymentMethodLabel: Record<OrderSummary['paymentMethod'], string> = {
  manual: 'Arrange with the atelier', cod: 'Cash on delivery',
}

export function InvoiceDownload({ number, sample, path, init }: { number: string; sample: boolean | null; path: string; init?: RequestInit }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  async function save() {
    setBusy(true)
    setProblem('')
    try {
      const response = await apiRequest('/api/v1' + path, { cache: 'no-store', credentials: 'same-origin', ...init })
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        throw new Error(error?.message ?? 'Invoice download failed. Try again.')
      }
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = number + '.pdf'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Invoice download failed. Try again.') }
    finally { setBusy(false) }
  }
  return <div className="order-invoice">
    <button className="button secondary" type="button" disabled={busy} onClick={() => void save()}>
      {busy ? 'Preparing invoice…' : 'Download invoice'}
    </button><small>{number}{sample && ' · Staging sample'}</small>
    {problem && <p role="alert" className="order-notice">{problem}</p>}
  </div>
}
