# LC Billing commerce backend pilot

## Result

**The cashier and shopper never claimed the same last piece.** In one test the cashier held the piece while the shopper checked out. In another the shopper held it while the cashier submitted the bill. Those tests and eight more simultaneous races each produced one sale or one reservation. Replaying a quote returned the original order. Repeating a dispatch deducted the barcode once.

The implementation lives in LC Billing on `codex/unified-commerce` from `db75877`. The backend modules, API contracts, Drizzle SQL and regression tests came from `lc-landing` at `0d56bb6`. Both React frontends remain there. No hosted database, deployment, customer registration policy, checkout policy or payment settings were changed.

## What changed

- The [Fastify backend](api/app.ts) is a separate local package in Billing. It keeps the existing customer routes, cookie sessions, cart, wishlist, recovery, orders, invoice and media services. Staff requests use a verified Billing bearer token. Billing roles and explicit online grants determine access. The pilot has no separate Atelier login.
- The [catalogue endpoints](api/billing/routes.ts) link a Billing product UUID to one web listing. Staff map each colour and size to exact physical labels. The initial web price defaults to Billing's price and can be edited independently. Publishing uses the original image, content and revision checks.
- The [shelf](pilot/001_shelf.sql) admits individually identified, costed whole pieces. It excludes measured fabric, shared labels, legacy receipt ranges, split stock and active invoice conflicts. Online availability is counted on-hand stock less reservations and allocations. Additional stock needs an explicit scan.
- The [database guard](pilot/002_reservations.sql) runs on the original Billing inventory row. Online checkout records the order and locks its pieces in one transaction. POS uses the existing `shop_checkout_invoice` path. A conflict rolls back the invoice and payment. The unchanged POS lookup can still show a physically present reserved piece until the cashier tries to sell it.
- The [fulfilment rules](pilot/003_fulfillment.sql) require every allocated barcode to be scanned before dispatch. Approval, receipt, a matching scan and inspection must all succeed before a returned piece can be sold. Damaged pieces stay unavailable. Acquisition cost and the two financial histories remain separate.
- [Workbook batches](api/billing/batches.ts) reuse the existing parsed workbook format. Preview and apply must match the same employee, operation, contents and verified physical IDs within 30 minutes. The pilot permits one existing label per imported variant. Stock reconciliation and receiving remain in Billing.

## Local verification

| Check | Result |
| --- | --- |
| Billing baseline | 163 tests, TypeScript and build passed |
| Original ecommerce baseline | 36 unit tests, 105 database tests, 13 browser tests, typecheck and builds passed |
| Reused backend in Billing | 30 unit tests and 105 database tests passed |
| [Integrated pilot](api/test/pilot.test.ts) | 17 tests including desktop and mobile storefront checkout, dropped response recovery, both lock orders, POS vs POS, web vs web, expiry, cancellation, partial cancellation, returns, exchanges, invoice PDF, payments, refunds, role isolation and repeated batches |
| [Fresh installation and restore](scripts/verify.sh) | Retail data and sequence values matched before and after migration. Separate pre-pilot and combined restores matched table contents and sequences. The combined restore matched the media files and had zero balance differences. |

The original and copied regression suites overlap. The browser baseline used an isolated local copy on a free port. Integrated browser tests used the unchanged customer build. Identity tests used synthetic Billing roles and a local Auth fixture.

## Reproduce

Use Node 24 and PostgreSQL 16 with server and client tools on PATH. Run as an ordinary user. From the Billing repository root, run the following against an existing connected-mode customer build produced with `VITE_PHASE1_API=1 npm run build` in lc-landing.

```sh
cd commerce
npm ci
npx playwright install chromium
LC_STOREFRONT_DIST=/absolute/path/to/lc-landing/dist npm run verify
```

Without `LC_STOREFRONT_DIST` the integrated browser case is skipped. The runner creates and removes its own loopback PostgreSQL cluster, uses synthetic data and checks both restore points. The standalone regression suite runs in a separate database. Keep the two databases separate.

For interactive local development, `npm run build`, `npm run pilot:bootstrap` and `npm run pilot:migrate` prepare an **empty disposable** database named `lc_pilot_test` on 127.0.0.1 using `LC_PILOT_DATABASE_URL`. Bootstrap simulates the Supabase tables needed by Billing. The migration runner adds the private commerce schema and retail triggers inside a transaction, checks applied file hashes and leaves both normal deployment migration chains alone. Run `npm run pilot:start` with a loopback `PUBLIC_ORIGIN`, `LC_PILOT_AUTH_ORIGIN` and `LC_PILOT_AUTH_KEY` for a local Auth service. Use a test media directory outside the checkout. The original policy and secret checks still apply. Never use production credentials.

The API contract is served under `/api/v1/openapi.json`. The main sequence is as follows.

1. Find a product through `GET /staff/billing/products` and inspect `GET /staff/billing/products/{id}/pieces`.
2. Create the draft with `POST /staff/billing/listings`. Use `POST /staff/billing/pieces` for additional labels. Use the existing catalogue, taxonomy and media endpoints to edit and publish.
3. Submit the customer's quote through `POST /checkout/orders`. Confirm via the existing order transition endpoint, create a shipment and read `GET /staff/billing/orders/{reference}/pieces`.
4. Scan each piece through `POST /staff/billing/scan` before dispatch. Use `POST /staff/billing/inspection` against a received case before the existing inspection command.

## Cutover remains gated

This is a synthetic one-shelf rehearsal. Native Billing screens, staff grant administration, customer frontend placement, production identity integration, historical mappings, real data and media reconciliation, full Atelier workflow parity, actual scanner and printer testing, and operational rollback after live writes remain open. Keep Atelier available. A pre-pilot restore is appropriate only before accepting new writes. After any live writes, pause both channels, reconcile orders, stock and financial entries, then approve a replay plan before switching writers. Production cutover and retirement require separate authorization.
