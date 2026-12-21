import { Link, useParams } from 'react-router-dom'
import { Photo } from './ui'
import { money } from './catalog'

// Editorial samples are deliberately outside the sellable catalogue and cart API.
const samples = [
  { id: 'gulabi', name: 'Gulabi Organza Saree', image: 'silk-rose', price: 3500, colour: 'Rose', size: 'Free size' },
  { id: 'zari', name: 'Zari Silk Saree', image: 'silk-drape', price: 5400, colour: 'Wine', size: 'Free size' },
  { id: 'mauve', name: 'Mauve Festive Saree', image: 'lavender', price: 2450, colour: 'Mauve', size: 'Free size' },
  { id: 'peach', name: 'Peach Embroidered Suit', image: 'peach', price: 1800, colour: 'Peach', size: 'M' },
  { id: 'plum', name: 'Plum Anarkali', image: 'silk-plum', price: 3900, colour: 'Plum', size: 'M' },
]
export function SampleShelf() {
  return <section className="page-width collection-editorial" aria-label="Store previews">
    <p className="eyebrow">Store preview</p>
    <h2>Sample <em>occasionwear</em></h2>
    <p>These five pieces are for browsing tests. Orders are unavailable.</p>
    <div className="product-grid lookbook-grid">
      {samples.map(item => <article className="sample-card" key={item.id}>
        <Link to={'/sample/' + item.id} className="product-card-media">
          <Photo name={item.image} alt={item.name + ' sample'} responsive />
        </Link>
        <div className="product-card-copy">
          <small>Test preview</small>
          <h3><Link to={'/sample/' + item.id}>{item.name}</Link></h3>
          <p>{money(item.price)} · Sample price</p>
        </div>
      </article>)}
    </div>
  </section>
}
export function SamplePage() {
  const { id } = useParams()
  const item = samples.find(sample => sample.id === id)
  if (!item) return <div className="page-width account-loading"><h1>Sample unavailable</h1><Link to="/collections">Browse collections</Link></div>
  return <div className="product-page page-width">
    <p className="eyebrow">Test preview</p>
    <div className="product-layout grid">
      <figure className="sample-gallery"><Photo name={item.image} alt={item.name + ' sample'} eager responsive /></figure>
      <section className="product-info">
        <h1>{item.name}</h1><p className="product-price">{money(item.price)} · Sample price</p>
        <p>Colour · {item.colour}</p><p>Size · {item.size}</p>
        <p>This is a preview for testing the storefront. Purchases are unavailable.</p>
        <Link className="text-link" to="/collections">Back to collections</Link>
      </section>
    </div>
  </div>
}
