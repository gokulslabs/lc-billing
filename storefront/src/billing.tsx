import { useEffect, useState, type MouseEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { apiRequest, connectBilling, phase1Request } from './phase1-api'
import { notice, type StaffUser } from './admin/shared'
import { Dashboard } from './staff'
import css from './styles.css?inline'
import billing from './billing.css?inline'

function Workspace({ fullPage }: { fullPage: boolean }) {
  const [user, setUser] = useState<StaffUser>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    phase1Request<StaffUser>('/staff/billing/session', { signal: controller.signal })
      .then(setUser)
      .catch((e) => {
        if (!controller.signal.aborted) setError(notice(e))
      })
    return () => controller.abort()
  }, [])
  async function download(event: MouseEvent) {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link || link.origin !== location.origin || !link.pathname.startsWith('/api/v1/staff/')) return
    event.preventDefault()
    try {
      const response = await apiRequest(link.href)
      if (!response.ok) throw Error('Download failed')
      const a = document.createElement('a')
      a.download =
        response.headers.get('content-disposition')?.match(/filename="?([^";]+)/i)?.[1] ??
        link.pathname.split('/').pop()!
      a.href = URL.createObjectURL(await response.blob())
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 30000)
      setError('')
    } catch {
      setError('Could not download the file. Check access and retry.')
    }
  }
  return (
    <div onClick={download}>
      {error && (
        <p role="alert" className="admin-alert">
          {error}
        </p>
      )}
      {user ? <Dashboard user={user} fullPage={fullPage} /> : !error && <p role="status">Checking Billing access…</p>}
    </div>
  )
}
export function mount(host: HTMLElement, provider: () => Promise<string>, fullPage = false) {
  connectBilling(provider)
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = css.replaceAll(':root', ':host') + billing
  const node = document.createElement('div')
  shadow.replaceChildren(style, node)
  const root = createRoot(node)
  root.render(<Workspace fullPage={fullPage} />)
  return () => {
    root.unmount()
    shadow.replaceChildren()
  }
}
