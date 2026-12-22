# LC Billing commerce backend pilot

## Result

**The cashier and shopper never claimed the same last piece.** In one test the cashier held the piece while the shopper checked out. In another the shopper held it while the cashier submitted the bill. Those tests and eight more simultaneous races each produced one sale or one reservation. Replaying a quote returned the original order. Repeating a dispatch deducted the barcode once.

The implementation lives in LC Billing on `codex/unified-commerce` from `db75877`. The backend modules, API contracts, Drizzle SQL and regression tests came from `lc-landing` at `0d56bb6`. The customer site and adapted Atelier screens now live in Billing under `storefront/`. The approved migration was applied to the existing Billing Supabase project. The hosted app, registration, checkout and payment settings remain unchanged.

## What changed

- The [Fastify backend](api/app.ts) is a separate local package in Billing. It keeps the existing customer routes, cookie sessions, cart, wishlist, recovery, orders, invoice and media services. Staff requests use a verified Billing bearer token. Billing roles and explicit online grants determine access. The pilot has no separate Atelier login.
- The [catalogue endpoints](api/billing/routes.ts) link a Billing product UUID to one web listing. Staff map each colour and size to exact physical labels. The initial web price defaults to Billing's price and can be edited independently. Publishing uses the original image, content and revision checks.
- The [shelf](pilot/001_shelf.sql) admits individually identified, costed whole pieces. It excludes measured fabric, shared labels, legacy receipt ranges, split stock and active invoice conflicts. Online availability is counted on-hand stock less reservations and allocations. Additional stock needs an explicit scan.
- The [database guard](pilot/002_reservations.sql) runs on the original Billing inventory row. Online checkout records the order and locks its pieces in one transaction. POS uses the existing `shop_checkout_invoice` path. A conflict rolls back the invoice and payment. With the local commerce bridge enabled, POS preview also warns the cashier at scan time.
- The [fulfilment rules](pilot/003_fulfillment.sql) require every allocated barcode to be scanned before dispatch. Approval, receipt, a matching scan and inspection must all succeed before a returned piece can be sold. Damaged pieces stay unavailable. Acquisition cost and the two financial histories remain separate.
- [Workbook batches](api/billing/batches.ts) reuse the existing parsed workbook format. Preview and apply must match the same employee, operation, contents and verified physical IDs within 30 minutes. The pilot permits one existing label per imported variant. Stock reconciliation and receiving remain in Billing.

## Run the integrated system locally

See the [integration report](../UNIFIED_COMMERCE_COMPLETION_REPORT.md) for setup, synthetic logins, publishing instructions and verification results. With the three packages installed and PostgreSQL 16 and Node 24 on PATH, run from the Billing root.

```sh
npm run demo:store
```

Open [Billing](http://127.0.0.1:3100/admin-login) and [the store](http://127.0.0.1:3100). The script builds both interfaces, starts private local services and prepares one disposable database. Ctrl+C discards the synthetic records and demo media.

## Listing existing Billing stock

Search by name or code under Online Store → Products → List Billing product. Results show available label counts and how many can be listed. Select a product to see reasons for blocked labels. The category defaults to its Billing group. A website category name can be edited independently. Leave Collection blank to use the general Shop all collection.

Select matching barcodes now, or create a draft without stock and upload photos. Save the draft. To complete it later, reopen the draft, choose the printed label under SKU variants, and enter colour, size and online price. Publishing checks available physical stock. Automatically created categories and collections stay private until first publication. Manually saved taxonomy settings take precedence.

For a database already on commerce 009, run `npm run build && node scripts/listing-upgrade.mjs > /tmp/lc-listing-upgrade.sql` from the commerce directory to **generate** the transactional SQL. Apply the reviewed upgrade before deploying the new API. It validates the previous checksums and records 010. The prior application can run with the additive schema if an application rollback is needed. Keep the Billing sidebar setting unchanged.

## Abandoned bag reminder

Checkout offers an unchecked opt-in for one email reminder. A successful quote schedules it four hours later. A new quote without consent cancels it, and placing an order removes it. The mail worker checks that the bag still contains items and that no later order was placed. The link returns the shopper to checkout on the same device; stock and prices are checked again there. Sent reminder records are removed after 30 days and stale unsent records after 24 hours.

For an existing commerce installation, apply `011_order_mail` first if needed. Then generate the checked additive upgrade with `npm run build && node scripts/cart-upgrade.mjs > /tmp/lc-cart-upgrade.sql` and apply it before deploying the new API. Sending requires the verified Gmail SMTP setting `LC_GMAIL_APP_PASSWORD`; without it, checkout continues normally but reminders are queued without delivery.

## API sequence

The API contract is served under `/api/v1/openapi.json`. The main sequence is as follows.

1. Find a product through `GET /staff/billing/products` and inspect `GET /staff/billing/products/{id}/pieces`.
2. Create the draft with `POST /staff/billing/listings`. Omit category and collection for defaults. Send `variants: []` for a photo-only draft. Use `POST /staff/billing/pieces` for additional labels. Use the existing catalogue, taxonomy and media endpoints to edit and publish.
3. Submit the customer's quote through `POST /checkout/orders`. Confirm via the existing order transition endpoint, create a shipment and read `GET /staff/billing/orders/{reference}/pieces`.
4. Scan each piece through `POST /staff/billing/scan` before dispatch. Use `POST /staff/billing/inspection` against a received case before the existing inspection command.

## Cutover remains gated

The demo uses isolated synthetic stock. Keep Atelier available pending production identity checks, historical reconciliation, device tests, operational rollback approval and explicit cutover authorization.
