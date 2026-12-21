import { ArrowUpRight } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { collectionUrl, imagePath } from './catalog'
import { useBoutique } from './boutique'

export function CampaignHero() {
  const editorial = useBoutique()?.editorial
  const campaign = editorial?.campaign
  const mobile = editorial?.campaignMobile

  const media = useRef<HTMLElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const eligible = window.matchMedia('(min-width: 901px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)')
    let cancel: (() => void) | undefined
    let timer: number | undefined
    let revision = 0
    function update() {
      const token = ++revision
      cancel?.()
      cancel = undefined
      window.clearTimeout(timer)
      if (!eligible.matches) return
      timer = window.setTimeout(async () => {
        const photo = image.current
        const surface = canvas.current
        if (!photo || !surface) return
        try {
          await photo.decode()
          if (token !== revision) return
          const context = surface.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'low-power' })
          if (!context) return
          const { mountSilk } = await import('./silk-surface')
          if (token !== revision) return
          const bitmap = await createImageBitmap(photo, { imageOrientation: 'flipY' })
          if (token === revision && media.current && !context.isContextLost()) {
            cancel = mountSilk(media.current, bitmap, surface, context)
          } else {
            bitmap.close()
          }
        } catch {
          // The picture remains visible if the renderer or image decode is unavailable.
        }
      }, 420)
    }

    update()
    eligible.addEventListener('change', update)
    return () => {
      revision++
      eligible.removeEventListener('change', update)
      window.clearTimeout(timer)
      cancel?.()
    }
  }, [campaign?.image])

  return <section className={campaign || mobile ? "campaign" : "campaign campaign-immersive"} aria-labelledby="home-title">
    <div className="campaign-spread">
      <div className="campaign-words">
        <p className="eyebrow campaign-label">Indian occasionwear</p>
        <h1 id="home-title" className={editorial?.headline ? 'campaign-custom-title' : undefined}>
          {editorial?.headline || <>Silk in{' '}<br /><em>Motion.</em></>}
        </h1>
        <div className="campaign-action">
          <p>{editorial?.subtitle || 'Silk, organza and fine embroidery for weddings and celebrations.'}</p>
          <Link className="button primary campaign-button" to={collectionUrl()}>
            Shop all <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
          <Link className="campaign-secondary text-link" to="/collections?sort=new">New arrivals</Link>
        </div>
      </div>
      <figure className="campaign-plate" ref={media}>
        <picture>
          {!campaign && !mobile && <source media="(min-width: 701px)" srcSet="/images/motion-md.webp 1320w, /images/motion.webp 1774w" sizes="100vw" />}
          {mobile && <source media="(max-width: 700px)" srcSet={imagePath(mobile.image)} />}
          {!campaign && !mobile && <source media="(max-width: 450px)" srcSet="/images/motion-phone.webp" />}
          <img ref={image} src={imagePath(campaign?.image ?? 'motion-phone-lg')}
            srcSet={campaign ? undefined : '/images/motion-phone.webp 720w, /images/motion-phone-lg.webp 941w'}
            sizes="(max-width: 700px) 100vw, 56vw"
            alt={campaign?.alt ?? mobile?.alt ?? 'Campaign portrait of a model in wine silk under a carved stone arch'}
            draggable={false} fetchPriority="high" />
        </picture>
        <canvas className="silk-canvas" ref={canvas} aria-hidden="true" />
      </figure>
    </div>
  </section>
}
