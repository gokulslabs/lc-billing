import { useSelected } from './listing'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { ContactLinks, FittingForm, useBoutique } from './boutique'
import { collectionUrl } from './catalog'
import { useCatalog } from './catalog-provider'
import { CampaignHero } from './hero'
import { Dialog, Photo, ProductCard } from './ui'

function CollectionEditorial() {
  const { collections, products, status } = useCatalog()
  const featured = useBoutique()?.editorial.featuredCollections ?? []
  const curated = featured.flatMap(slug => collections.filter(item => item.id === slug))
  const choices = curated.length ? curated : collections
  const spread = useRef<HTMLDivElement>(null)
  const hasChoices = choices.length > 0

  useEffect(() => {
    const element = spread.current
    if (!element || !hasChoices || !matchMedia('(prefers-reduced-motion: no-preference)').matches) return
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      element.dataset.revealed = ''
      observer.disconnect()
    }, { rootMargin: '0px 0px -48px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasChoices])

  const fallback: Record<string, { image: string; alt: string }> = {
    sarees: { image: 'silk-drape', alt: 'Campaign portrait of a model wearing a black cherry silk saree' },
    lehengas: { image: 'silk-cut', alt: 'Campaign portrait of a model wearing a sage lehenga' },
    suits: { image: 'silk-plum', alt: 'Campaign portrait of a model wearing a plum Anarkali' },
    bespoke: { image: 'silk-fitting', alt: 'Campaign portrait of an ivory lehenga in a stone atelier' },
  }

  return <section className="collection-editorial page-width" aria-labelledby="collections-title">
    <div className="edit-heading">
      <div><p className="eyebrow">The collections</p><h2 id="collections-title">Drape, cut <em>&amp; craft.</em></h2></div>
      <p>From the fluid fall of a saree to the structure of an embroidered lehenga. Find the silhouette that feels like you.</p>
    </div>
    <div className="edit-spread" ref={spread}>
      {choices.slice(0, 2).map(choice => {
        const piece = products.find(product => product.collection === choice.id)
        const cover = piece?.variants[0]
        const photo = choice.detail
          ? { image: choice.detail.image, alt: choice.detail.caption }
          : cover?.images[0]
            ? { image: cover.images[0], alt: cover.alt[0] || piece?.name || choice.name }
            : fallback[choice.id] ?? fallback.bespoke
        return <Link to={collectionUrl(choice.id)} key={choice.id} className="edit-look">
          <figure>
            <div className="edit-look-media">
              <Photo name={photo.image} alt={photo.alt} responsive="(max-width: 700px) 68vw, 38vw" />
            </div>
            <figcaption>{choice.name}<ArrowUpRight size={18} aria-hidden="true" /></figcaption>
          </figure>
        </Link>
      })}
      <nav className="edit-index" aria-label="Shop by silhouette">
        {choices.map(item => <Link key={item.id} to={collectionUrl(item.id)}>{item.name}<ArrowUpRight size={15} aria-hidden="true" /></Link>)}
        <Link to={collectionUrl()}>View all collections<ArrowUpRight size={15} aria-hidden="true" /></Link>
      </nav>
      {status === 'loading' && <div className="edit-skeleton" aria-hidden="true" />}
    </div>
  </section>
}

function Bespoke() {
  const [open, setOpen] = useState(false)
  return <section className="bespoke page-width" id="bespoke-appointment" tabIndex={-1} aria-labelledby="bespoke-title">
    <div className="bespoke-copy">
      <p className="eyebrow">Bridal &amp; bespoke</p>
      <h2 id="bespoke-title">Made for<br /><em>your occasion.</em></h2>
      <p>Bring an occasion, an idea or a fabric you love. We’ll shape the silhouette and refine the fit with you, from the first measurements to the final fitting.</p>
      <button className="button primary" type="button" onClick={() => setOpen(true)}>Plan a fitting <ArrowUpRight size={16} aria-hidden="true" /></button>
    </div>
    <figure className="bespoke-plate">
      <div className="bespoke-image">
        <Photo name="silk-fitting" alt="Campaign portrait of an ivory lehenga in a stone atelier" responsive="(max-width: 700px) 100vw, 48vw" />
      </div>
      <figcaption>Bridal campaign</figcaption>
    </figure>
    {open && <Dialog title="Bespoke fitting" close={() => setOpen(false)}><FittingForm done={() => setOpen(false)} /></Dialog>}
  </section>
}

function VisitStudio() {
  const business = useBoutique()?.business
  return <section className="studio page-width" aria-labelledby="studio-title">
    <div>
      <p className="eyebrow">The boutique</p>
      <h2 id="studio-title">Visit the <em>atelier.</em></h2>
    </div>
    <div className="studio-details">
      {business?.address && <address>{business.address}</address>}
      {business?.hours && <p className="boutique-copy">{business.hours}</p>}
      <div className="studio-links"><Link className="text-link" to="/contact">Contact &amp; opening hours</Link><ContactLinks directions /></div>
    </div>
  </section>
}

export function Home() {
  const { products: feed, collections, revision } = useCatalog()
  const content = useBoutique()?.editorial
  const selections = [...(content?.featuredProducts ?? []), ...(content?.newArrivals ?? [])]
  const {items: selected} = useSelected(selections,feed,revision)
  const products = selected.length ? selected : feed
  const curated = (content?.featuredProducts ?? []).flatMap(slug => products.filter(product => product.id === slug))
  const arrivals = (content?.newArrivals ?? []).flatMap(slug => products.filter(product => product.id === slug))
  const newEdit = arrivals.length ? arrivals : curated.length ? curated : [...products].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 4)
  const extra = curated.filter(product => !newEdit.some(arrival => arrival.id === product.id))
  const promotion = content?.promotion
  const promotionLink = collections.some(collection => collection.id === promotion?.collection) ? promotion?.collection : undefined
  const sections = content?.sections ?? ['campaign', 'collections', 'arrivals', 'craft', 'bespoke']
  const blocks: Record<string, ReactNode> = {
    campaign: <CampaignHero />,
    collections: <CollectionEditorial />,
    arrivals: <section className="arrivals page-width" aria-labelledby="arrivals-title">
      <div className="section-heading">
        <div><p className="eyebrow">From the collection</p><h2 id="arrivals-title">The <em>new edit.</em></h2></div>
        <Link className="text-link" to={collectionUrl() + '?sort=new'}>View all arrivals <ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
      <div className="product-grid home-products lookbook-grid">
        {newEdit.map(product => <ProductCard key={product.id} product={product} />)}
      </div>
      {extra.length > 0 && <div className="boutique-featured">
        <h3>Selected by the atelier</h3>
        <div className="product-grid home-products lookbook-grid">{extra.map(product => <ProductCard key={product.id} product={product} />)}</div>
      </div>}
    </section>,
    promotion: promotion && <section className="boutique-promotion page-width">
      {promotion.image && <Photo name={promotion.image.image} alt={promotion.image.alt} responsive="(max-width: 700px) 100vw, 50vw" />}
      <div><h2>{promotion.headline}</h2><p className="boutique-copy">{promotion.copy}</p>
        <Link className="text-link" to={collectionUrl(promotionLink)}>Explore the collection</Link></div>
    </section>,
    craft: <section className="craft" aria-labelledby="craft-title">
      <figure className="craft-image">
        <Photo name="silk-weave" alt="Hands smoothing wine coloured silk on a worktable" responsive="(max-width: 700px) 100vw, 58vw" />
      </figure>
      <div className="craft-copy">
        <p className="eyebrow">Inside the atelier</p>
        <h2 id="craft-title">It starts with<br /><em>the cloth.</em></h2>
        <p>We start with the way a fabric moves. A silk border needs room to fall. A light organza asks for a different cut. Those details guide the way we make each piece.</p>
        <Link className="text-link" to="/our-story">Read our story <ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
    </section>,
    bespoke: <Bespoke />,
  }

  return <>
    {sections.length === 0 ? <section className="page-width page-intro"><h1>Explore the collections</h1><Link className="button primary" to="/collections">Shop occasionwear</Link></section> :
      <>{!sections.includes('campaign') && <h1 className="sr-only">Explore the collections</h1>}
        {sections.map(section => <div className="boutique-home-section" key={section}>{blocks[section]}</div>)}</>}
    <VisitStudio />
  </>
}

export function Story() {
  const business = useBoutique()?.business
  return <div className="story-page">
    <section className="page-width house-story">
      <div className="house-story-copy">
        <p className="eyebrow">The house</p>
        <h1>A sense <em>of occasion.</em></h1>
        <p>{business?.description || 'We make Indian occasionwear for the weddings, festivals and family evenings that stay with you.'}</p>
        <Link to="/contact" className="text-link">Visit the atelier <ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
      <figure className="house-story-photo">
        <Photo name="silk-drape" alt="Campaign portrait of a silk saree under a stone arch" responsive="(max-width: 700px) 100vw, 47vw" eager />
        <figcaption>Campaign photography</figcaption>
      </figure>
    </section>
    <section className="story-chapter page-width">
      <h2>It begins with <em>the fabric.</em></h2>
      <div>
        <p>At {business?.name ?? 'Ladies Collections'}, a light organza needs space to move. A heavier silk takes beautifully to a generous border. We choose the cut, the drape and the embroidery with those qualities in mind.</p>
        <p>For bespoke pieces, we start with how you want to feel on the day and work through the details together, from the first measurements to the final fitting.</p>
        <Link to="/#bespoke-appointment" className="text-link">Plan a fitting <ArrowUpRight size={15} aria-hidden="true" /></Link>
      </div>
    </section>
    <VisitStudio />
  </div>
}
