import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import type { Config } from '../config.js'
import type { Database } from '../db/index.js'
import { readProducts, productVisible } from '../catalog/routes.js'
import { products, collections, categories } from '../catalog/schema.js'
import { publicSettings } from './settings.js'

const html = (value:string) => value.replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]!))
const jsonLd = (value:unknown) => JSON.stringify(value).replaceAll('<','\\u003c')
const routes = new Set(['/','/collections','/our-story','/delivery','/privacy','/terms','/returns','/contact'])
const privateRoute = /^\/(?:staff|account|orders|checkout|wishlist|sample)(?:\/|$)/
export const blockCrawling = (config:Config) => config.LC_ENABLE_FIXTURES === '1' || process.env.RAILWAY_ENVIRONMENT_NAME === 'staging' || /(?:^|[.-])staging[.-]/i.test(new URL(config.PUBLIC_ORIGIN).hostname)
const imagePath = (image:string) => image.startsWith('/') ? image : '/images/'+image+'.webp'
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function postalAddress(address: string) {
  const street = address.trim().replace(/\s*\n\s*/g, ', ')
  const match = /^(.+),\s*([^,]+),\s*([^,]+?)\s+(\d{6}),\s*India$/i.exec(street)
  const type = { '@type': 'PostalAddress' }
  if (!match) return { ...type, streetAddress: street }
  const [, streetAddress, addressLocality, addressRegion, postalCode] = match
  return { ...type, streetAddress, addressLocality: addressLocality.trim(), addressRegion: addressRegion.trim(), postalCode, addressCountry: 'IN' }
}

function openingHoursSpecification(hours: string) {
  const entries = []
  for (const line of hours.trim().split('\n')) {
    if (!line.trim()) continue
    const match = /^([a-z]+)(?: to ([a-z]+))?,\s*(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\s+to\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)(?:\s+IST)?$/i.exec(line.trim())
    if (!match) return []
    const [, first, last, openHour, openMinute, openPeriod, closeHour, closeMinute, closePeriod] = match
    const start = weekdays.findIndex(day => day.toLowerCase() === first.toLowerCase())
    const end = last ? weekdays.findIndex(day => day.toLowerCase() === last.toLowerCase()) : start
    if (start < 0 || end < start || [openHour, closeHour].some(hour => Number(hour) < 1 || Number(hour) > 12)) return []
    const time = (hour: string, minute: string | undefined, period: string) =>
      String(Number(hour) % 12 + (period.toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0') + ':' + (minute ?? '00')
    entries.push({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: weekdays.slice(start, end + 1),
      opens: time(openHour, openMinute, openPeriod),
      closes: time(closeHour, closeMinute, closePeriod),
    })
  }
  return entries
}

export async function sitemap(db:Database, config:Config) {
  const [catalog, lines]=await Promise.all([
    db.select({slug:products.slug}).from(products).innerJoin(collections,eq(products.collectionId,collections.id))
      .leftJoin(categories,eq(products.categoryId,categories.id)).where(productVisible).orderBy(products.slug),
    db.select({slug:collections.slug}).from(collections).where(eq(collections.published,true)).orderBy(collections.slug),
  ])
  const paths=[...routes,...catalog.map(item=>'/product/'+item.slug),...lines.filter(item=>item.slug!=='shop-all').map(item=>'/collections/'+item.slug)]
  return '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+
    paths.map(path=>`<url><loc>${html(config.PUBLIC_ORIGIN+path)}</loc></url>`).join('')+'</urlset>'
}

export async function seoPage(db:Database,config:Config,url:string) {
  const site=await publicSettings(db,config)
  const original=new URL(url,config.PUBLIC_ORIGIN).pathname
  const route=original==='/'?'/':original.replace(/\/$/,'')
  const path=route==='/collections/shop-all'?'/collections':route
  const match=/^\/(product|collections)\/([a-z0-9-]{1,100})$/.exec(path)
  const canonical=config.PUBLIC_ORIGIN+path
  const { business } = site
  const name = business.name
  const address = business.address ? postalAddress(business.address) : undefined
  const locality = address && 'addressLocality' in address ? address.addressLocality : undefined
  const hours = address ? openingHoursSpecification(business.hours) : []
  const homeUrl = config.PUBLIC_ORIGIN + '/'
  const homeTitle = locality ? `${name} | Boutique in ${locality}` : name
  const showCampaign = site.editorial.sections.includes('campaign')
  const homepageHeading = showCampaign ? site.editorial.headline || 'Silk in Motion' : 'Explore the collections'
  let title = path === '/' ? homeTitle : name
  let description = business.description?.trim().split(/\n\s*\n/, 1)[0] || (showCampaign && site.editorial.subtitle) || 'Indian couture and occasionwear. Discover sarees, lehengas, suits and bespoke pieces.'
  let cover = showCampaign && site.editorial.campaign ? config.PUBLIC_ORIGIN + imagePath(site.editorial.campaign.image) : config.PUBLIC_ORIGIN + '/images/motion.webp'
  const organisation = {
    '@context': 'https://schema.org',
    '@type': address ? 'ClothingStore' : 'Organization',
    '@id': homeUrl + '#boutique',
    name,
    url: homeUrl,
    description,
    ...(address ? { address, currenciesAccepted: 'INR' } : {}),
    ...(hours.length ? { openingHoursSpecification: hours } : {}),
    ...(business.logo ? { logo: config.PUBLIC_ORIGIN + imagePath(business.logo.image) } : {}),
    ...(business.email ? { email: business.email } : {}),
    ...(business.phone ? { telephone: business.phone } : {}),
    sameAs: [business.instagram, business.facebook].filter(Boolean),
  }
  const structured: object[] = [organisation]
  if (path === '/') structured.push({
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name,
    url: homeUrl,
    publisher: { '@id': organisation['@id'] },
  })
  let body=''
  let status=200
  if (match?.[1]==='product') {
    const [item]=await readProducts(db,eq(products.slug,match[2]),1)
    if(!item) status=404
    else {
      title=item.name+' — '+name; description=(item.description || item.subtitle).slice(0,160)
      if(item.gallery[0]) cover=config.PUBLIC_ORIGIN+imagePath(item.gallery[0].image)
      body=`<main><nav><a href="/">${html(name)}</a> · <a href="/collections/${html(item.collection)}">Shop this collection</a></nav><h1>${html(item.name)}</h1><p>${html(item.description)}</p>${item.gallery.slice(0,4).map(img=>`<img width="420" src="${html(imagePath(img.image))}" alt="${html(img.alt)}">`).join('')}<h2>Available pieces</h2><ul>${item.skus.map(sku=>`<li>${html(sku.color)} · ${html(sku.size)} · INR ${(sku.pricePaise/100).toFixed(2)}</li>`).join('')}</ul><p>${html(item.fabric)}</p></main>`
      structured.push({'@context':'https://schema.org','@type':'Product',name:item.name,description:item.description,image:item.gallery.map(img=>config.PUBLIC_ORIGIN+imagePath(img.image)),
        brand:{'@type':'Brand',name},offers:item.skus.map(sku=>({'@type':'Offer',url:canonical,sku:sku.code,priceCurrency:'INR',price:(sku.pricePaise/100).toFixed(2),availability:'https://schema.org/'+(sku.available?'InStock':'OutOfStock')}))})
      structured.push({'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[
        {'@type':'ListItem',position:1,name,item:config.PUBLIC_ORIGIN+'/'},{'@type':'ListItem',position:2,name:'Collections',item:config.PUBLIC_ORIGIN+'/collections/'+item.collection},
        {'@type':'ListItem',position:3,name:item.name,item:canonical}]})
    }
  } else if (match?.[1]==='collections' || path==='/collections') {
    const [line]=match?await db.select().from(collections).where(eq(collections.slug,match[2])):[]
    const collection = line
    if(match && !collection?.published) status=404
    else {
      const display=collection?.name ?? 'Collections'
      title=display+' — '+name;description=(collection?.description || description).slice(0,160)
      if (collection?.detail?.image) cover = config.PUBLIC_ORIGIN + imagePath(collection.detail.image)
      const items=await readProducts(db,line ? eq(collections.slug, line.slug) : undefined,50)
      body=`<main><h1>${html(display)}</h1><p>${html(description)}</p><ul>${items.map(item=>`<li><a href="/product/${html(item.slug)}">${html(item.name)}</a><p>${html(item.subtitle)}</p></li>`).join('')}</ul></main>`
      structured.push({'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[{'@type':'ListItem',position:1,name,item:config.PUBLIC_ORIGIN+'/'},{'@type':'ListItem',position:2,name:display,item:canonical}]})
    }
  } else if(path==='/') {
    const choices=await db.select({slug:collections.slug,name:collections.name}).from(collections).where(eq(collections.published,true))
    const collectionLinks = choices.filter(choice => choice.slug !== 'shop-all')
      .map(choice => `<a href="/collections/${html(choice.slug)}">${html(choice.name)}</a>`)
    const visit = business.address
      ? `<section><h2>${html(locality ? `Visit the boutique in ${locality}` : 'Visit the boutique')}</h2><address>${html(business.address)}</address><p>${html(business.hours)}</p><a href="/contact">Contact &amp; opening hours</a></section>`
      : ''
    body = `<main><h1>${html(homepageHeading)}</h1><p>${html(description)}</p><nav>${['<a href="/collections">Shop all</a>', ...collectionLinks].join(' · ')}</nav>${visit}</main>`
  } else if (/^\/sample\/(gulabi|zari|mauve|peach|plum)$/.test(path)) {
    title = 'Test preview — ' + name
    body = '<main><h1>Test preview</h1><p>Purchases are unavailable for sample pieces.</p></main>'
  } else if (path === '/our-story') {
    title = 'Inside the atelier — ' + name
    body = `<main><h1>Follow the thread</h1><p>${html(site.business.description || 'The atelier makes Indian occasionwear for weddings, festivals and family celebrations.')}</p><a href="/collections">Explore the collections</a></main>`
  } else if (routes.has(path)) {
    const policies = { '/delivery': 'Delivery policy', '/privacy': 'Privacy policy', '/terms': 'Terms and conditions',
      '/returns': 'Return policy', '/contact': 'Contact the atelier' }
    const key = path.slice(1) as 'delivery' | 'privacy' | 'terms' | 'returns'
    const contact = path === '/contact'
    const heading = policies[path as keyof typeof policies]
    const copy = contact ? [site.business.address, site.business.hours, site.business.email, site.business.phone].filter(Boolean).join('\n') : site.business[key]
    title = heading + ' — ' + name
    if (copy) description = copy.slice(0, 160)
    body = `<main><h1>${html(heading)}</h1><p>${html(copy || 'Contact the atelier for current information.')}</p></main>`
  } else if (path.startsWith('/sample/') || !privateRoute.test(path)) status=404
  if (status===404) {title='Page unavailable — '+name;body='<main><h1>Page unavailable</h1><p><a href="/collections">Browse the collections</a></p></main>'}
  const noIndex=blockCrawling(config) || privateRoute.test(path) || status!==200
  const head=`<title>${html(title)}</title><meta name="description" content="${html(description)}">${!privateRoute.test(path)&&status===200?`<link rel="canonical" href="${html(canonical)}">`:''}
  ${noIndex?'<meta name="robots" content="noindex, nofollow">':''}<meta property="og:title" content="${html(title)}"><meta property="og:description" content="${html(description)}">
  <meta property="og:type" content="${match?.[1] === 'product' && status === 200 ? 'product' : 'website'}"><meta property="og:url" content="${html(canonical)}"><meta property="og:image" content="${html(cover)}"><meta name="twitter:card" content="summary_large_image">
  ${status===200&&!privateRoute.test(path)?`<script type="application/ld+json">${jsonLd(structured)}</script>`:''}`
  const template=(await readFile(resolve('dist','index.html'),'utf8')).replace(/<title>[^<]*<\/title>/g,'')
    .replace(/<meta\s+(?:name="description"|property="og:[^"]+"|name="twitter:[^"]+")[^>]*>/g,'')
  // Match the first picture source before React loads, without preloading a
  // stock portrait over a bespoke campaign or on unrelated routes.
  const preload = path === '/' && showCampaign && !site.editorial.campaign && !site.editorial.campaignMobile
    ? '<link rel="preload" as="image" href="/images/motion-phone.webp" media="(max-width: 450px)" fetchpriority="high">' +
      '<link rel="preload" as="image" imagesrcset="/images/motion-phone.webp 720w, /images/motion-phone-lg.webp 941w" imagesizes="(max-width: 700px) 100vw, 56vw" media="(min-width: 451px)" fetchpriority="high">'
    : ''
  return {status,noIndex,content:template.replace('<link rel="icon"', preload+'<link rel="icon"').replace('</head>',()=>head+'</head>').replace('<div id="root"></div>',()=>`<div id="root" data-home-title="${html(homeTitle)}">${body}</div>`)}
}
