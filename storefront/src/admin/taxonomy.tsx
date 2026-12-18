import { Photo } from './photo'
import { useState, type FormEvent } from 'react'
import type { Taxonomy, TaxonomyInput } from '../../api/catalog/contracts'
import { phase1Request } from '../phase1-api'
import { uploadImage } from './products'
import { notice, send } from './shared'
import { imagePath } from '../catalog'

export function TaxonomyDesk({ kind, rows, refresh }: { kind: 'categories' | 'collections'; rows: Taxonomy[]; refresh: () => void }) {
  const [editing, setEditing] = useState<string | null>()
  const [draft, setDraft] = useState<TaxonomyInput>({ slug: '', name: '', description: '', position: 0, status: 'draft', detail: null })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function edit(row?: Taxonomy) {
    setMessage('')
    setError('')
    setEditing(row?.slug ?? null)
    setDraft(row ? { slug: row.slug, name: row.name, description: row.description, position: row.position, status: row.status, detail: row.detail }
      : { slug: '', name: '', description: '', position: 0, status: 'draft', detail: null })
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await phase1Request('/staff/catalog/taxonomy/' + kind + (editing ? '/' + editing : ''), send(draft, editing ? 'PUT' : 'POST'))
      refresh()
      setEditing(undefined)
      setMessage('Saved.')
    } catch (error) {
      setError(notice(error))
    } finally {
      setBusy(false)
    }
  }

  const name = kind === 'categories' ? 'category' : 'collection'
  return <>
    <div className="admin-section-title"><div><h2>{kind === 'categories' ? 'Categories' : 'Collections'}</h2>
      <p>{rows.length} catalog groupings</p></div><button className="button primary" type="button" onClick={() => edit()}>New {name}</button></div>
    {message && <p role="status" className="admin-note">{message}</p>}
    {error && <p role="alert" className="admin-alert">{error}</p>}
    {editing !== undefined && <form onSubmit={save} className="admin-editor">
      <fieldset className="admin-form-panel" disabled={busy}><legend>{editing ? 'Edit ' : 'New '}{name}</legend>
        <div className="admin-form-grid">
          <label>Name<input required maxLength={120} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
          <label>URL slug<input required maxLength={100} readOnly={editing !== null} pattern="[a-z0-9]+(-[a-z0-9]+)*"
            value={draft.slug} onChange={e => setDraft({ ...draft, slug: e.target.value })} /></label>
          <label>Status<select value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value as TaxonomyInput['status'] })}>
            <option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option>
          </select></label>
          <label>Display order<input required type="number" min={0} max={100000} value={draft.position} onChange={e => setDraft({ ...draft, position: Number(e.target.value) })} /></label>
        </div>
        <label>Description<textarea rows={3} maxLength={5000} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
        {draft.status !== 'published' && editing && <p>Products in this {name} are hidden while it is unpublished.</p>}
        {kind === 'collections' && <>
          <label>Editorial photo<input type="file" accept="image/jpeg,image/png,image/webp" onChange={async e => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            setBusy(true)
            setError('')
            try {
              const { image } = await uploadImage(file)
              setDraft(prev => ({ ...prev, detail: { image, caption: prev.detail?.caption || prev.name } }))
            } catch (error) {
              setError(error instanceof Error ? error.message : notice(error))
            } finally {
              setBusy(false)
            }
          }} /></label>
          {draft.detail && <>
            <Photo className="admin-taxonomy-image" alt="" src={imagePath(draft.detail.image)} />
            <label>Photo caption<input required maxLength={120} value={draft.detail.caption} onChange={e => setDraft({ ...draft, detail: { ...draft.detail!, caption: e.target.value } })} /></label>
            <button className="text-link" type="button" onClick={() => setDraft({ ...draft, detail: null })}>Remove photo</button>
          </>}
        </>}
        <div className="admin-actions"><button className="button primary" type="submit">Save {name}</button>
          <button className="button secondary" type="button" onClick={() => setEditing(undefined)}>Cancel</button></div>
      </fieldset>
    </form>}
    <div className="admin-list">{rows.map(row => <button key={row.id} className="admin-list-row" type="button" onClick={() => edit(row)}>
      <span><strong>{row.name}</strong><small>{row.slug}</small></span><span className={'admin-state ' + row.status}>{row.status}</span>
    </button>)}</div>
  </>
}
