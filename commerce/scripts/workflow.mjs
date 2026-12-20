import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const browser = await chromium.launch()
const billing = 'http://127.0.0.1:3100'
const shop = billing
const failures = []
async function pageFor(mobile = false) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 940 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (err) => {
    console.error(err.message)
    failures.push(err.message)
  })
  page.on('response', async (r) => {
    if (
      r.status() >= 400 &&
      !(r.status() === 401 && r.url().endsWith('customer/session')) &&
      !(r.status() === 403 && r.url().endsWith('billing/session'))
    ) {
      failures.push([r.status(), new URL(r.url()).pathname])
      console.error(r.status(), new URL(r.url()).pathname, (await r.text().catch(() => '')).slice(0, 155))
    }
  })
  await page.route('**/*', (r) =>
    new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort(),
  )
  return page
}
const button = (page, name) => page.getByRole('button', { name, exact: true })
const admin = await pageFor()
async function login(page, user = 'admin') {
  await page.goto(billing + '/admin-login')
  await page.locator('#email').fill(user + '@example.test')
  await page.locator('#password').fill('Cotton-Mango!27')
  await page.locator('#password').press('Enter')
  await page.waitForURL(/admin\//)
}
const desk = admin.locator('.admin-shell')
const tab = (name) => button(desk.locator('nav'), name).click()
try {
  // Keep the signed-in token inside the browser. Reuse it for the cashier's preview endpoint.
  let preview
  admin.on('request', (r) => {
    if (r.url().endsWith('/staff/billing/session')) {
      const authorization = r.headers().authorization
      preview = async () =>
        admin.request.get(billing + '/api/invoices/preview?inventoryNo=IN7012347', {
          headers: { authorization },
        })
    }
  })
  await login(admin)
  await admin.locator('[data-sidebar="menu-button"][href="/admin/inventory"]').waitFor()
  assert.equal(await admin.getByRole('link', { name: 'Online Store' }).count(), 0)
  await admin.getByRole('link', { name: 'Team', exact: true }).click()
  await button(admin, 'Set module access for Demo staff').click()
  const modules = admin.getByRole('dialog')
  await modules.getByRole('checkbox').first().waitFor()
  assert.equal(await modules.getByText('Online Store', { exact: true }).count(), 0)
  for (const box of await modules.getByRole('checkbox').all()) await box.uncheck()
  await modules.getByLabel('Overview', { exact: true }).check()
  await button(modules, 'Save access').click()
  await admin.getByText('Module access saved.').first().waitFor()
  const limited = await pageFor()
  await login(limited, 'staff')
  await limited.getByText('Access restricted.').first().waitFor()
  assert.equal(await limited.getByRole('link', { name: 'New invoice' }).count(), 0)
  await limited.goto(billing + '/admin/online-store')
  await limited.waitForURL(billing + '/admin/dashboard')
  await limited.getByText('Access restricted.').first().waitFor()
  await limited.close()
  const master = await pageFor()
  await login(master, 'master')
  await button(master, 'View DEMO-Imran').waitFor()
  assert.equal(await button(master, 'View DEMO-Adil').count(), 0)
  await button(master, 'View DEMO-Imran').click()
  await button(master, 'Back to Tailoring').waitFor()
  await master.waitForLoadState('networkidle')
  assert.doesNotMatch(await master.locator('body').innerText(), /415|₹|Stitching charge|Bill number/)
  await master.close()
  console.log('Billing module access saved and Master restricted to assigned work without financial requests')
  await admin.goto(billing + '/admin/online-store')
  await desk.getByText('Confirmed order value', { exact: false }).waitFor()
  console.log('Open Online Store')
  await admin.screenshot({ path: '/tmp/lc-desk.png' })
  const buttons = await desk.locator('nav button').allTextContents()
  assert.equal(buttons.length, 15)
  for (const name of buttons) {
    await tab(name)
    await desk.locator('.admin-content h2, .admin-content h3, [role=alert]').first().waitFor()
    await admin.waitForTimeout(350)
    console.log(name, (await desk.locator('.admin-content').innerText()).slice(0, 68).replaceAll('\n', ' '))
    const alert = await desk.locator('[role=alert]').allTextContents()
    assert.deepEqual(alert, [])
  }
  await tab('Staff access')
  const staffGrant = desk.getByLabel('Demo staff')
  await staffGrant.selectOption('inventory')
  await admin.waitForLoadState('networkidle')
  const staff = await pageFor()
  await login(staff, 'staff')
  await staff.locator('[data-sidebar="menu-button"][href="/admin/dashboard"]').waitFor()
  assert.equal(await staff.getByRole('link', { name: 'Online Store' }).count(), 0)
  await staff.goto(billing + '/admin/online-store')
  const nav = staff.locator('.admin-shell nav')
  await button(nav, 'Inventory').waitFor()
  assert.deepEqual(await nav.locator('button').allTextContents(), ['Orders', 'Inventory'])
  await button(nav, 'Orders').click()
  await staff.locator('.admin-content h2').waitFor()
  await staffGrant.selectOption('viewer')
  await admin.waitForLoadState('networkidle')
  await staff.reload()
  await button(nav, 'Inventory').waitFor()
  assert.deepEqual(await nav.locator('button').allTextContents(), ['Inventory'])
  await staffGrant.selectOption('')
  await admin.waitForLoadState('networkidle')
  await staff.reload()
  await staff.waitForURL(/admin\/dashboard/)
  assert.equal(await staff.getByRole('link', { name: 'Online Store' }).count(), 0)
  await staff.close()
  console.log('Staff grants, viewer restriction and revocation passed')
  await tab('Store settings')
  await desk.getByLabel('Accept new online orders').setChecked(false)
  await button(desk, 'Publish store settings').click()
  await desk.getByText('Store settings published.').waitFor()
  assert.equal((await (await admin.request.get(shop + '/api/v1/checkout/status')).json()).enabled, false)
  await desk.getByLabel('Accept new online orders').setChecked(true)
  const resume = admin.waitForResponse(
    (r) => r.url().endsWith('staff/store-settings') && r.request().method() === 'PUT',
  )
  await button(desk, 'Publish store settings').click()
  assert.equal((await resume).status(), 200)
  assert.equal((await (await admin.request.get(shop + '/api/v1/checkout/status')).json()).enabled, true)
  console.log('Local store settings saved and reflected in checkout')
  await tab('Products')
  const image = await import('sharp').then(({ default: sharp }) =>
    sharp({ create: { width: 800, height: 1100, channels: 3, background: '#934a65' } })
      .png()
      .toBuffer(),
  )
  await button(desk, 'List Billing product').click()
  await desk.getByRole('button', { name: /Teal test saree.*1 available labels.*0 ready to list/ }).click()
  await desk.getByText(/Missing purchase cost/).waitFor()
  await button(desk, 'Create online draft').click()
  await desk.getByLabel('Upload image').setInputFiles({ name: 'draft.png', mimeType: 'image/png', buffer: image })
  await desk.locator('.admin-media-row img').evaluate((i) => i.decode())
  assert.ok(await button(desk,'Publish product').isDisabled())
  await button(desk,'Save draft').click()
  await desk.getByRole('button',{name:/Teal test saree.*0 variants/}).click()
  await desk.locator('.admin-media-row img').evaluate((i) => i.decode())
  await desk.getByText(/Missing purchase cost/).waitFor()
  await button(desk,'Back to products').click()
  console.log('Photo saved and reopened without stock, publication disabled')
  await button(desk, 'List Billing product').click()
  await desk.getByRole('button', { name: /Rose cotton kurta/ }).click()
  await desk.locator('select[name=collection]').selectOption('spring')
  await desk.getByLabel('IN7012347').check()
  await desk.getByLabel('Size', { exact: true }).fill('M')
  await desk.getByLabel('Colour', { exact: true }).fill('Rose')
  await desk.getByLabel('Online price (₹)').fill('1395')
  await button(desk, 'Create online draft').click()
  for (const [name, text] of Object.entries({
    Description: 'Handcrafted kurta',
    'Fabric and composition': 'Cotton',
    'Care instructions': 'Cold wash',
    'Dispatch information': 'Three days',
    'Size guide instructions': 'Regular fit',
  })) {
    await desk.getByLabel(name, { exact: true }).fill(text)
  }
  await desk
    .getByLabel('Upload image')
    .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: image })
  await desk.getByLabel('Image description').fill('Rose cotton kurta')
  await desk.locator('.admin-media-row img').evaluate((i) => i.decode())
  await button(desk, 'Publish product').click()
  await desk.locator('.admin-state.published').first().waitFor()
  console.log('Published with uploaded photo and online price')
  assert.equal((await (await preview()).json()).preview.available, 1)
  const shopper = await pageFor(true)
  assert.equal(
    await desk.getByRole('link', { name: 'Open online admin panel' }).getAttribute('href'),
    '/online-store-admin',
  )
  await desk.getByRole('link', { name: 'Open online admin panel' }).click()
  await admin.waitForURL(billing + '/online-store-admin')
  await desk.getByRole('link', { name: 'Back to Billing' }).waitFor()
  await desk.getByRole('link', { name: 'Back to Billing' }).click()
  await admin.waitForURL(billing + '/admin/online-store')
  await desk.getByText('Confirmed order value', { exact: false }).waitFor()
  await shopper.goto(shop + '/')
  await shopper.locator('.storefront #bespoke-appointment').waitFor({ state: 'attached' })
  const sitemap = await shopper.request.get(shop + '/sitemap.xml')
  assert.ok((await sitemap.text()).includes(shop + '/product/spr-002'))
  await shopper.goto(shop + '/collections/spring')
  await shopper.locator('a[href^="/product/spr-002"]').first().waitFor()
  await shopper.goto(shop + '/collections/shop-all')
  await shopper.locator('a[href^="/product/spr-002"]').first().click()
  await shopper.getByRole('heading', { name: 'Rose cotton kurta' }).first().waitFor()
  await shopper
    .locator('main img[src*="/api/v1/media/"]')
    .first()
    .evaluate((i) => i.decode())
  assert.equal(await shopper.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  const product = async () => (await shopper.request.get(shop + '/api/v1/products/spr-002')).json()
  const item = await product()
  assert.equal(item.skus[0].pricePaise, 139500)
  assert.equal(item.skus[0].available, true)
  await button(shopper, 'M').click()
  await button(shopper, 'Add to Bag').filter({ visible: true }).first().click()
  await shopper.getByRole('dialog').getByRole('link', { name: 'Checkout' }).click()
  const fields = {
    email: 'visitor@example.test',
    recipientName: 'Test Visitor',
    phone: '9000000000',
    addressLine1: '12 Sample lane',
    city: 'Mumbai',
    state: 'Maharashtra',
    pinCode: '400001',
  }
  for (const [name, value] of Object.entries(fields))
    await shopper.locator('.checkout-form input[name=' + name + ']').fill(value)
  await button(shopper, 'Review order').click()
  const confirmation = shopper.waitForResponse((r) => r.url().endsWith('/checkout/orders'))
  await button(shopper, 'Request order').click()
  const { order, guestCode } = await (await confirmation).json()
  await shopper.getByLabel('Guest access code').waitFor()
  assert.equal((await product()).skus[0].available, false)
  assert.equal((await preview()).status(), 409)
  console.log('Shopper ordered', order.reference, 'and reserved the last piece')
  await tab('Orders')
  await desk.getByRole('button', { name: new RegExp(order.reference) }).click()
  await button(desk, 'Confirm order').click()
  await button(desk, 'Issue invoice').click()
  const invoice = admin.waitForEvent('download')
  await button(desk, 'Download invoice').click()
  assert.ok((await invoice).suggestedFilename().endsWith('.pdf'))
  await button(desk, 'Prepare shipment').click()
  await desk.getByLabel('Courier', { exact: true }).fill('Sample carrier')
  await desk.getByLabel('Tracking number').fill('TEST-TRACK-1234')
  await desk.getByLabel('Quantity for SPR-002').fill('1')
  await button(desk, 'Create shipment').click()
  await desk.getByLabel('Scan barcode').fill('IN7012347')
  await button(desk, 'Verify barcode').click()
  await desk.getByText(/IN7012347 · Scanned/).waitFor()
  for (const label of ['Download picking list', 'Download packing slip']) {
    const file = admin.waitForEvent('download')
    await desk.getByText(label, { exact: true }).click()
    assert.ok(await (await file).path())
  }
  await desk.getByLabel('Shipment action').selectOption('dispatch')
  await button(desk, 'Save shipment update').click()
  await desk.locator('option[value="deliver"]').waitFor({ state: 'attached' })
  await shopper.goto(shop + '/orders/guest/' + order.reference + '#' + guestCode)
  await shopper.reload()
  await shopper
    .getByText(/TEST-TRACK-1234/)
    .first()
    .waitFor()
  assert.equal((await product()).skus[0].available, false)
  await tab('Inventory')
  await desk.getByText(/On hand: 0/).waitFor()
  await desk.getByText(/Available: 0 · Reserved: 0 · Allocated: 0/).waitFor()
  console.log(
    'Confirmed, downloaded invoice, scanned, packed, dispatched, tracking updated and zero remaining',
  )
  await tab('Orders')
  await desk.getByLabel('Order reference').fill(order.reference)
  await button(desk, 'Find order').click()
  await desk.getByLabel('Shipment action').selectOption('deliver')
  await button(desk, 'Save shipment update').click()
  await desk.getByText('Delivered', { exact: true }).first().waitFor()
  async function money(kind, rupees) {
    const form = desk.locator('.admin-finance')
    await form.getByLabel('Record type').selectOption(kind)
    await form.getByLabel('Amount in rupees').fill(String(rupees))
    await form.getByLabel('Manual reference').fill('DEMO-' + kind)
    await form.getByLabel('Reason or note').fill('Local test only')
    await button(form, 'Record ' + kind).click()
    await form
      .getByText(new RegExp('DEMO-' + kind, 'i'))
      .first()
      .waitFor()
  }
  await money('payment', order.totals.totalPaise / 100)
  await shopper.reload()
  await button(shopper, 'Request return').click()
  await shopper.getByLabel('Quantity for SPR-002').fill('1')
  await shopper.getByLabel('Reason', { exact: true }).fill('Size review')
  await button(shopper, 'Send request').click()
  await shopper.getByRole('heading', { name: 'Requests' }).waitFor()
  await button(desk, 'Refresh fulfillment').click()
  for (const label of ['Save request decision', 'Receive returned pieces']) {
    await button(desk, label).waitFor()
    await desk.getByLabel('Aftercare note').fill('Local review')
    await button(desk, label).click()
  }
  await desk.getByLabel('Disposition').selectOption('sellable')
  await desk.getByLabel('Scan barcode').fill('IN7012347')
  await button(desk, 'Record inspection').click()
  await desk.getByText('IN7012347 · sellable').waitFor()
  assert.equal((await product()).skus[0].available, false)
  await desk.getByLabel('Sellable SPR-002', { exact: true }).fill('1')
  await desk.getByLabel('Aftercare note').fill('Verified piece')
  await button(desk, 'Approve inspection').click()
  await desk.getByText(/1 sellable/).waitFor()
  assert.equal((await product()).skus[0].available, true)
  await money('refund', 1395)
  assert.equal((await (await preview()).json()).preview.available, 1)
  console.log('Recorded payment, returned, inspected, restored stock once and refunded')
  assert.deepEqual(failures, [])
} catch (error) {
  for (const context of browser.contexts())
    for (const page of context.pages())
      if (page !== admin) console.error((await page.locator('body').innerText()).slice(0, 450))
  console.error(
    (await desk.innerText({ timeout: 1000 }).catch(() => admin.locator('body').innerText())).slice(-1000),
  )
  await admin.screenshot({ path: '/tmp/lc-error.png' })
  throw error
} finally {
  await browser.close()
}
