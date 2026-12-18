import { expect, test } from '@playwright/test'

const origin = 'http://127.0.0.1:54891'
const api = origin + '/api/v1'
const headers = { origin }
const address = { recipientName: 'Mira தமிழ்', phone: '9876543210', addressLine1: '14 Sample Lane', addressLine2: '',
  city: 'Mumbai', state: 'Maharashtra', pinCode: '400001' }

test('only offers customer registration when the server allows it', async ({ page }) => {
  await page.goto('/account/login')
  await expect(page.getByRole('link', { name: 'Create an account' })).toBeVisible()
  await page.getByRole('link', { name: 'Create an account' }).click()
  await expect(page.getByLabel('Full name')).toBeVisible()

  await page.route('**/api/v1/storefront', async route => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), registrationEnabled: false } })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Registration is currently closed.' })).toBeVisible()
  await expect(page.getByLabel('Full name')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create account' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCount(0)
})

test('customer recovers checkout after staff pauses intake without changing approved terms', async ({ browser, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // The isolated storefront regression fixture uses the original API to stage policy changes.
  // The integrated workspace exercises Billing bearer authentication in workflow.mjs.
  const post = (path:string,data:object) => page.request.post(api+path,{headers,data})
  expect((await post('/staff/session',{email:'browser-admin@example.test',password:'Browser fixture only password'})).status()).toBe(202)
  expect((await page.request.get(api + '/staff/session')).status()).toBe(401)
  expect((await post('/staff/session/mfa',{code:'0123456789abcdefabcd'})).status()).toBe(200)
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const shopper = await context.newPage()
  await shopper.goto(origin + '/product/meher-lehenga')
  await shopper.getByRole('button', { name: 'M', exact: true }).click()
  await shopper.locator('.sticky-add .button').click()
  await shopper.getByRole('dialog', { name: /Shopping Bag/ }).getByRole('link', { name: 'Checkout' }).click()
  const quote = (pinCode: string) => shopper.request.post(api + '/checkout/quotes', { headers, data: {
    email: 'browser-guest@example.test', paymentMethod: 'cod', destination: { address: { ...address, pinCode } },
  } })
  const before = await quote('400001')
  expect(before.status()).toBe(201)
  const snapshot = (await before.json()).snapshot
  expect(snapshot.totals.deliveryPaise).toBe(23000)
  const toggle = async (enabled: boolean) => {
    const current=await page.request.get(api+'/staff/store-settings').then(response=>response.json())
    expect((await page.request.put(api+'/staff/store-settings',{headers,data:{...current,intakeEnabled:enabled}})).status()).toBe(200)
    await expect.poll(async () => (await (await page.request.get(api + '/checkout/status')).json()).enabled).toBe(enabled)
  }
  await toggle(false)
  expect((await quote('400001')).status()).toBe(503)
  await toggle(true)
  expect((await quote('400099')).status()).toBe(409)
  const available = await quote('400001')
  expect(available.status()).toBe(201)
  expect((await available.json()).snapshot).toEqual(snapshot)
  const placed = await shopper.request.post(api + '/checkout/orders', { headers, data: { quoteId: (await available.json()).id } })
  expect(placed.status()).toBe(201)
  const { order, guestCode } = await placed.json()
  await shopper.goto(origin + '/orders/guest/' + order.reference + '#' + guestCode)
  await expect(shopper.getByRole('heading', { name: 'Order ' + order.reference, exact: true })).toBeVisible()
  expect((await page.request.post(api + '/staff/orders/' + order.reference + '/transition',
    { headers, data: { action: 'cancel', reason: 'Browser fixture completed' } })).status()).toBe(200)
  await context.close()
})

test('recovers interrupted legacy wishlist and acknowledged-on-server bag write on phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    if (sessionStorage.getItem('browser-fixture-injected')) return
    sessionStorage.setItem('browser-fixture-injected', '1')
    localStorage.setItem('lc-bag', JSON.stringify([{ productId: 'meher-lehenga', color: 'Sage green', size: 'M', quantity: 2 }]))
    localStorage.setItem('lc-wishlist', JSON.stringify(['meher-lehenga']))
  })
  await page.route('**/api/v1/shop/legacy-cart/*', async route => {
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort()
  })
  await page.route('**/api/v1/shop/wishlist/meher-lehenga', route => route.fulfill({ status: 503, json: { message: 'Synthetic interruption' } }))
  const failed = page.waitForResponse(r => r.url().endsWith('/shop/wishlist/meher-lehenga') && r.status() === 503)
  await page.goto('/wishlist')
  await failed
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('lc-bag') ?? '[]'))).toHaveLength(1)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('lc-wishlist') ?? '[]'))).toEqual(['meher-lehenga'])
  await page.unroute('**/api/v1/shop/legacy-cart/*')
  await page.unroute('**/api/v1/shop/wishlist/meher-lehenga')
  await page.reload()
  await expect.poll(async () => (await (await page.request.get(api + '/shop/wishlist')).json()).items).toEqual(['meher-lehenga'])
  expect((await (await page.request.get(api + '/shop/cart')).json()).items).toMatchObject([{ quantity: 2 }])
  await expect.poll(() => page.evaluate(() => localStorage.getItem('lc-wishlist'))).toBe('[]')
  expect(await page.evaluate(() => localStorage.getItem('lc-bag'))).toBe('[]')
})

for (const mobile of [false, true]) {
  test(`adds selected SKU while listing is ${mobile ? 'interrupted on phone' : 'held on desktop'}`, async ({ browser }) => {
    const context = await browser.newContext(mobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    let reachedListing!: () => void
    let releaseListing!: () => void
    const requested = new Promise<void>(resolve => { reachedListing = resolve })
    const hold = new Promise<void>(resolve => { releaseListing = resolve })
    await page.route('**/api/v1/products?view=listing*', async route => {
      reachedListing()
      if (!mobile) await hold
      await route.abort()
    })
    try {
      const detail = page.waitForResponse(response => response.url() === api + '/products/meher-lehenga')
      await page.goto(origin + '/product/meher-lehenga')
      await requested
      const sku = (await (await detail).json()).skus.find((row: { code: string }) => row.code === 'LC-MEHER-SAGE-M')
      await page.getByRole('button', { name: 'M', exact: true }).click()
      const add = mobile ? page.locator('.sticky-add .button') : page.getByRole('button', { name: 'Add to Bag', exact: true }).filter({ visible: true })
      const posted = page.waitForResponse(response => response.url() === api + '/shop/cart/lines' && response.request().method() === 'POST')
      await add.click()
      const response = await posted
      expect(response.status()).toBe(200)
      expect(response.request().postDataJSON()).toEqual({ skuId: sku.id, quantity: 1 })
      const bag = page.getByRole('dialog', { name: /Shopping Bag/ })
      await expect(bag.getByRole('link', { name: 'Checkout', exact: true })).toBeVisible()
      expect((await (await page.request.get(api + '/shop/cart')).json()).items).toMatchObject([{ skuId: sku.id, quantity: 1 }])

      // Verify that a failed request leaves a message the shopper can act on.
      await bag.getByRole('button', { name: /close/i }).click()
      await page.route('**/api/v1/shop/cart/lines', route => route.abort())
      await add.click()
      await expect(bag.getByRole('alert')).toContainText('Check your connection and try again.')
      expect((await (await page.request.get(api + '/shop/cart')).json()).items).toMatchObject([{ skuId: sku.id, quantity: 1 }])
    } finally {
      releaseListing()
      await context.close()
    }
  })
}

test('all order views use the persisted invoice caption and download the same PDF', async ({ browser, page }) => {
  const { connect } = await import('../../commerce/dist-api/db/index.js')
  const { issueInvoice } = await import('../../commerce/dist-api/finance/service.js')
  const { db, pool } = connect(process.env.BROWSER_DATABASE_URL!)
  const staff = page.request
  const post = (path: string, data: object) => staff.post(api + path, { headers, data })
  const login = await post('/staff/session', { email: 'browser-admin@example.test', password: 'Browser fixture only password' })
  expect(login.status()).toBe(202)
  const verified = await post('/staff/session/mfa', { code: '1123456789abcdefabcd' })
  expect(verified.status()).toBe(200)
  const actor = (await verified.json()).id

  async function checkInvoice(view: import('@playwright/test').Page, number: string, sample: boolean) {
    await expect(view.locator('.order-invoice small')).toHaveText(number + (sample ? ' · Staging sample' : ''))
    const download = view.waitForEvent('download')
    await view.getByRole('button', { name: 'Download invoice' }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe(number + '.pdf')
    const stream = await file.createReadStream()
    const { buffer } = await import('node:stream/consumers')
    return buffer(stream!)
  }

  try {
    for (const guest of [true, false]) {
      const shopper = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
      try {
        const user = await shopper.newPage()
        const request = shopper.request
        const email = guest ? 'invoice-guest@example.test' : 'invoice-customer@example.test'
        if (!guest) expect((await request.post(api + '/customer/register', { headers, data: {
          email, fullName: 'Invoice Customer', password: 'Browser invoice customer password',
        } })).status()).toBe(201)
        const product = await (await request.get(api + '/products/meher-lehenga')).json()
        const skuId = product.skus.find((row: { code: string }) => row.code === 'LC-MEHER-SAGE-M').id
        for (const sample of [true, false]) {
          expect((await request.get(api + '/shop/cart')).status()).toBe(200)
          expect((await request.post(api + '/shop/cart/lines', { headers, data: { skuId, quantity: 1 } })).status()).toBe(200)
          const quote = await request.post(api + '/checkout/quotes', { headers, data: { email, destination: { address } } })
          expect(quote.status()).toBe(201)
          const placed = await request.post(api + '/checkout/orders', { headers, data: { quoteId: (await quote.json()).id } })
          expect(placed.status()).toBe(201)
          const { order, guestCode } = await placed.json()
          const ref = order.reference
          const path = '/staff/orders/' + ref
          expect((await post(path + '/transition', { action: 'confirm' })).status()).toBe(200)
          try {
            const invoice = await issueInvoice(db, ref, undefined, actor, { prefix: sample ? 'LC-STG' : 'LC-QA-LIVE', sample })
            await user.goto(guest ? '/orders/guest/' + ref + '#' + guestCode : '/account/orders/' + ref)
            const customerPdf = await checkInvoice(user, invoice.invoiceNumber, sample)
            expect(customerPdf.subarray(0, 5).toString()).toBe('%PDF-')
            const pdf=await staff.get(api+path+'/invoice')
            expect(pdf.status()).toBe(200)
            expect(await pdf.body()).toEqual(customerPdf)
          } finally {
            expect((await post(path + '/transition', { action: 'cancel', reason: 'Invoice browser fixture completed' })).status()).toBe(200)
          }
        }
      } finally { await shopper.close() }
    }
  } finally { await pool.end() }
})
