import { useEffect, useState, type ImgHTMLAttributes } from 'react'
import { apiRequest, storefrontOrigin } from '../phase1-api'

export function Photo({ src = '', ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const [object, setObject] = useState<string>()
  const uploaded = src.startsWith('/api/v1/media/')
  useEffect(() => {
    if (!uploaded) return
    const controller = new AbortController()
    let url = ''
    setObject(undefined)
    apiRequest(src, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error()
        const blob = await r.blob()
        if (!controller.signal.aborted) setObject((url = URL.createObjectURL(blob)))
      })
      .catch(() => {
        if (!controller.signal.aborted) setObject('')
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [src, uploaded])
  if (uploaded && !object) return <span>{object === '' ? 'Image unavailable' : 'Loading photo…'}</span>
  return <img {...props} src={uploaded ? object : src.startsWith('/') ? storefrontOrigin + src : src} />
}
