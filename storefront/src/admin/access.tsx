import { useEffect, useState } from 'react'
import { phase1Request } from '../phase1-api'
import { send, notice } from './shared'

type Person = { id: string; full_name: string; permission: 'viewer' | 'inventory' | null }
export function StaffAccess() {
  const [team, setTeam] = useState<Person[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    phase1Request<{ items: Person[] }>('/staff/billing/team')
      .then((r) => setTeam(r.items))
      .catch((e) => setError(notice(e)))
  }, [])
  async function change(person: Person, permission: Person['permission']) {
    setBusy(true)
    setError('')
    try {
      await phase1Request('/staff/billing/team', send({ employee: person.id, permission }, 'PUT'))
      setTeam((rows) => rows?.map((p) => (p.id === person.id ? { ...p, permission } : p)))
    } catch (e) {
      setError(notice(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <h2>Staff access</h2>
      <p>
        Billing admins manage the store. Masters have no online access. Add staff in Team, then choose their
        online permissions here.
      </p>
      {error && <p role="alert">{error}</p>}
      {team?.length === 0 && <p>No active staff accounts.</p>}
      {team?.map((person) => (
        <label key={person.id}>
          {person.full_name}
          <select
            disabled={busy}
            value={person.permission ?? ''}
            onChange={(e) => change(person, (e.target.value || null) as Person['permission'])}
          >
            <option value="">No access</option>
            <option value="viewer">View inventory</option>
            <option value="inventory">Inventory, orders and fulfillment</option>
          </select>
        </label>
      ))}
    </>
  )
}
