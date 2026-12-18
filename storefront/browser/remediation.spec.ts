import { expect, test, type Page } from '@playwright/test'
import { randomBytes, createHash } from 'node:crypto'
import pg from 'pg'

const url = new URL(process.env.BROWSER_DATABASE_URL!)
if (!['127.0.0.1','localhost'].includes(url.hostname) || !/^\/lc_[a-z0-9_]*test$/.test(url.pathname)) {
  throw Error('Use a disposable loopback browser database')
}
const pool = new pg.Pool({connectionString:url.href})
test.afterAll(async()=>{await pool.end()})
const origin = 'http://127.0.0.1:54891'
const fields = { recipientName:'Sample Visitor', phone:'9000000000', addressLine1:'12 Example lane',
  city:'Mumbai', state:'Maharashtra', pinCode:'400001' }

async function review(page:Page, size:string, signedIn=false) {
  await page.goto('/product/meher-lehenga')
  await page.getByRole('button',{name:size,exact:true}).click()
  await page.getByRole('button',{name:'Add to Bag',exact:true}).filter({visible:true}).first().click()
  await page.getByRole('dialog').getByRole('link',{name:'Checkout'}).click()
  for (const [name,value] of Object.entries(signedIn ? fields : {email:'guest@example.test',...fields})) {
    await page.locator('.checkout-form input[name='+name+']').fill(value)
  }
  await page.getByRole('button',{name:'Review order'}).click()
  await expect(page.getByRole('button',{name:'Request order'})).toBeVisible()
}

async function verifySingleOrder(id:string) {
  const result = await pool.query(`select o.status,
    (select sum(quantity)::int from order_stock where order_id=o.id) as held,
    (select count(*)::int from order_events where order_id=o.id) as events,
    (select count(*)::int from payment_entries where order_id=o.id) as payments
    from customer_orders o where quote_id=$1`,[id])
  expect(result.rows).toEqual([{status:'pending_confirmation',held:1,events:1,payments:0}])
}

test('offline before send and interrupted before commit reuse the exact same quote', async ({page,context})=>{
  await review(page,'L')
  const submit = page.getByRole('button',{name:'Request order'})
  const ids:string[]=[]
  await page.route('**/checkout/orders',async route=>{
    ids.push(route.request().postDataJSON().quoteId)
    if (ids.length===1) return route.abort()
    await route.continue()
  })
  await context.setOffline(true)
  await submit.click()
  await expect(page.getByText(/offline\. Reconnect/)).toBeVisible()
  expect(ids).toHaveLength(0)
  await context.setOffline(false)
  await submit.click()
  await expect(page.getByText('Retry same request')).toBeVisible()
  expect((await page.request.get('/api/v1/shop/cart').then(r=>r.json())).items).toHaveLength(1)
  await page.reload()
  await page.getByText('Retry same request').click()
  await expect(page.getByLabel('Guest access code')).toBeVisible()
  expect(ids).toEqual([ids[0],ids[0]])
  await verifySingleOrder(ids[0])
})

test('phone lost response after commit recovers on another tab without another submission', async ({page,context})=>{
  await page.setViewportSize({width:390,height:844})
  await review(page,'S')
  let id=''
  let submissions=0
  await context.route('**/checkout/orders',async route=>{
    submissions++
    id=route.request().postDataJSON().quoteId
    const response=await route.fetch()
    expect(response.status()).toBe(201)
    await route.abort()
  })
  await page.route('**/checkout/recovery',route=>route.fulfill({status:503,body:'{}'}))
  await page.getByRole('button',{name:'Request order'}).evaluate((el:HTMLButtonElement)=>{el.click(); el.click()})
  await expect(page.getByText('Check again',{exact:true})).toBeVisible({timeout:8000})
  await page.close()
  const fresh=await context.newPage()
  await fresh.goto('/checkout')
  await expect(fresh.getByLabel('Guest access code')).toBeVisible()
  expect(submissions).toBe(1)
  expect(await fresh.evaluate(()=>localStorage.getItem('lc-checkout-submitting'))).toBeNull()
  await verifySingleOrder(id)
})

test('signed-in shopper recovers from a timeout after commit without double submission',async({page})=>{
  const registration=await page.request.post('/api/v1/customer/register',{headers:{origin},data:{
    fullName:'Timeout Shopper',email:'timeout-shopper@example.test',password:'Synthetic account timeout test',
  }})
  expect(registration.ok()).toBe(true)
  await review(page,'XL',true)
  let release!:()=>void
  const hold=new Promise<void>(resolve=>{release=resolve})
  const submitted:string[]=[]
  await page.route('**/checkout/orders',async route=>{
    submitted.push(route.request().postDataJSON().quoteId)
    const response=await route.fetch()
    expect(response.status()).toBe(201)
    await hold
    await route.abort()
  })
  try {
    await page.getByRole('button',{name:'Request order'}).click()
    await expect(page.getByText('Order request received',{exact:true})).toBeVisible({timeout:20000})
    expect(submitted).toHaveLength(1)
    await verifySingleOrder(submitted[0])
    await expect(page.getByLabel('Guest access code')).toHaveCount(0)
    await expect(page.getByRole('link',{name:'View in your orders'})).toBeVisible()
  } finally { release() }
})

test('first grid stays usable during delayed and failed pagination, back navigation restores the grid',async({page})=>{
  await pool.query(`with inserted as (
    insert into products(slug,collection_id,category_id,name,description,gallery,published,position)
    select 'page-check-'||i,collection_id,category_id,'Silk look '||i,'Discovery fixture',gallery,true,100
    from products cross join generate_series(1,130) i where slug='meher-lehenga'
    on conflict do nothing returning id,slug)
    insert into skus(product_id,code,barcode,color,size,price_paise)
    select id,upper(slug),upper(slug),'Sage green','M',320000 from inserted`)
  let resume!:()=>void
  const hold=new Promise<void>(resolve=>{resume=resolve})
  let calls=0
  await page.route('**/products?view=listing*',async route=>{
    calls++
    if (calls===2) {await hold; await route.abort(); return}
    await route.continue()
  })
  await page.goto('/collections?sort=featured')
  const cards=page.locator('.listing-grid article')
  await expect(cards).toHaveCount(24)
  expect(calls).toBe(1)
  await page.getByText('Load more',{exact:true}).click()
  await expect.poll(()=>calls).toBe(2)
  await expect(cards).toHaveCount(24)
  resume()
  await page.getByText('Try again',{exact:true}).click()
  await expect(cards).toHaveCount(48)
  const target=cards.nth(40).getByRole('link').first()
  await target.scrollIntoViewIfNeeded()
  const y=await page.evaluate(()=>scrollY)
  await target.click()
  await expect(page.locator('.gallery')).toBeVisible()
  await page.goBack()
  await expect(cards).toHaveCount(48)
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(y-60)
  const load = page.getByText('Load more',{exact:true})
  for (const count of [72,96]) {
    await load.click()
    await expect(cards).toHaveCount(count)
  }
  const names = await cards.locator('h3').allTextContents()
  await page.getByText('Next pieces',{exact:true}).click()
  await expect(cards).toHaveCount(24)
  await load.click()
  await expect(cards).toHaveCount(41)
  expect(new Set([...names,...await cards.locator('h3').allTextContents()]).size).toBe(137)
  await page.getByText('Back to first pieces').click()
  await expect(cards).toHaveCount(96)
  await page.getByRole('button',{name:'Search',exact:true}).click()
  await page.getByLabel('Search products').fill('page-check-99')
  await expect(page.getByRole('dialog').getByText('Silk look 99',{exact:true})).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto('/collections?q=page-check-99')
  await expect(cards).toHaveCount(1)
  await cards.first().locator('.wish-button,button[aria-label^="Save "]').first().click()
  await expect(cards.first().locator('button[aria-pressed=true]')).toBeVisible()
  await page.goto('/wishlist')
  await expect(page.getByText('Silk look 99',{exact:true})).toBeVisible()
})

test('mobile recovery request, reset, expired link and sign-in',async({page})=>{
  const email='recovery-phone@example.test'
  await page.setViewportSize({width:375,height:812})
  await page.goto('/account/login')
  await page.getByText('Forgot password?').click()
  await page.getByLabel('Verified email address').fill(email)
  await page.getByText('Request reset link').click()
  await expect(page.getByText(/verified account matches/)).toBeVisible()
  // Simulate the private link delivered out of band. No test API exposes it.
  const token=randomBytes(32).toString('base64url')
  await pool.query(`insert into customer_users(email,full_name,password_hash,email_verified_at,reset_digest,reset_expires_at)
    values($1,'Phone fixture','disabled',now(),$2,now()+interval '10 minutes')`,
    [email,createHash('sha256').update(token).digest('hex')])
  const password='Mobile fixture reset password'
  async function submit(){
    await page.goto('/account/reset#'+token)
    await page.getByLabel('New password',{exact:true}).fill(password)
    expect(page.url()).not.toContain(token)
    await page.getByLabel('Confirm password').fill(password)
    await page.getByText('Change password',{exact:true}).click()
  }
  await submit()
  await expect(page.getByText(/Password changed/)).toBeVisible()
  await page.goto('/account/login')
  await submit()
  await expect(page.getByRole('alert')).toContainText('already used')
  await page.getByText('Back to sign in').click()
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password',{exact:true}).fill(password)
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await expect(page).toHaveURL(origin+'/account')
})
