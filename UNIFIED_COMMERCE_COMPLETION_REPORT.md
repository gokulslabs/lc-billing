# Ladies Collections | Unified commerce

**Local integration on `codex/unified-commerce`.** Billing started at `50746a4`, including the shared-stock backend from `4585ff3`. The source was LC Landing at `0d56bb6` on `codex/lc-engineering`. Its worktree was left untouched. No deployment, production connection, data import, hosting change or payment gateway was involved.

## Start both applications

Use Node 24, PostgreSQL 16 server and client tools, and a non-root shell. On this Mac the launcher adds the Homebrew paths. Install dependencies once for a fresh checkout.

```sh
cd /Users/gokul/Downloads/lc-billing
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/postgresql@16/bin:$PATH"
npm ci
npm --prefix commerce ci
npm --prefix storefront ci
```

Start both applications from the Billing root.

```sh
bash commerce/scripts/local.sh
```

The launcher uses an installed PostgREST or downloads a checksum-verified local PostgREST 16.8 binary. It starts a private PostgreSQL cluster, local Auth fixture and PostgREST on loopback. Leave ports 3100, 3001, 54341 and 54342 free. Ctrl+C stops the demo and discards its database and uploaded media. Each fresh run starts with physical stock and no published products.

- Open [Billing](http://127.0.0.1:3100/admin-login). Sign in with `admin@example.test` and `Cotton-Mango!27`. Select **Catalogue → Online Store**.
- Open [the customer website](http://127.0.0.1:3001) or click **View storefront**. Customer sessions are separate. Guest checkout works with the synthetic Mumbai delivery area, for example PIN `400001`.
- **Staff access** uses Billing roles and existing access levels. Admins manage catalogue, finance and settings. Grant `staff@example.test` inventory viewing or inventory plus orders and fulfillment. Try it in a private window with the same demo password. Revoking access blocks subsequent requests. Masters are excluded. These are disposable users for the local Auth fixture only.

## Publish an item

1. Create products, receive purchases and print labels through Billing as usual. The demo has already received sample stock. In **Online Store → Products → List Billing product**, select **Rose cotton kurta** (`SPR-002`).
2. Choose **Kurtas** and **Spring**, enter size M and colour Rose, and check `IN7012347`. Keep the Billing price of ₹1,250 or set an online price such as ₹1,395. Select **Create online draft**.
3. Fill in description, composition, care, dispatch and size information. Add a photo and its description. Review the gallery and variants, then **Publish product**. Open [Collections](http://127.0.0.1:3001/collections) or [the published item](http://127.0.0.1:3001/product/spr-002). Update, unpublish or archive through the product editor.
4. **Inventory** shows linked pieces, reservations and allocations. Map additional verified labels to the correct variant here. Review excluded labels under **Unmapped Billing labels**. The sample fabric `IN7012351` remains POS-only.
5. For a batch, use **Imports & media**. Download the Excel template, choose Excel or CSV, validate, review errors, match photos, upload and confirm the draft import. Use the existing product code and one exact eligible barcode per imported variant on the counted shelf. Review and approve publication from **Products**. Preview and apply are tied to the same employee, operation, contents and physical identity for 30 minutes. Retrying a committed operation returns the recorded outcome.

## Process an order

1. Add size M to the bag, check out and retain the reference and guest access code. A pending order reserves the specific label immediately.
2. In **Orders**, search by reference or filter the queue. Open the order, confirm, issue the invoice, prepare a shipment, fill in carrier, tracking and quantity, and create it.
3. Scan the reserved barcode and choose **Verify barcode**. Download the picking list and packing slip. Pack the goods, choose **Dispatch** and save the shipment update. Check tracking from the customer's order page. Record delivery and any manual payment against the order.
4. Review requests on the order. Approve and receive the return, scan the returned label, record its disposition and approve inspection. Only sellable pieces are released. For an exchange allocate eligible replacement stock and scan it before dispatch. Use the order's finance controls for any manual refund.

## Code and data

| Area | Reuse and integration |
| --- | --- |
| Customer site | Copied LC Landing's complete `src/`, `public/`, entry HTML, package manifests, Vite and TypeScript configuration and browser tests under `storefront/`. This includes hero photography, silk effects, styles, fonts, home, collections, products, bag, wishlist, account, addresses, checkout, order tracking, aftercare and policies. Kept the original customer design and Fastify SEO and sitemap routes. Removed the separate staff entry from the shopper app. |
| Billing | The existing sidebar route lazy-loads the adapted Atelier React screens inside Billing with isolated styles. `npm --prefix storefront run build` independently builds the customer site. `npm --prefix storefront run build:desk` builds the management bundle before Billing's build. No second staff login. |
| Management | Dashboard, Products, Categories, Collections, Orders, Finance, Inventory, Imports & media, Promotions, Customers, Fittings, Reports, Store settings, Staff access and Audit history. Product galleries, size charts, variants, homepage content, aftercare, exchanges, invoices, COD and manual ledgers remain within their related screens. Reused the original workbook parser, retry logic and Sharp full-size and thumbnail storage. |
| API and identity | The local Billing bridge forwards the current user's bearer token to Fastify. The backend verifies it with local Auth and checks Billing roles, staff grants and archive status. Customer operations retain cookie sessions. Shared contracts are checked byte-for-byte by the regression runner. |
| Stock | One PostgreSQL database. A listing references the original Billing product UUID. Each mapped SKU links to exact physical rows. Available stock equals eligible on-hand pieces less reservations and allocations. Checkout creates the order and locks stock in one transaction. POS preview reports reserved labels and the database rejects a racing sale at commit. Dispatch deducts once, expiry and cancellation release once, and inspection controls restocking. Original costs and channel ledgers remain intact. |
| Scope | Only individually counted, costed whole pieces are eligible. Shared labels, measured fabric, overlapping historical ranges, split stock and unresolved receipt or invoice conflicts stay out of online stock. All physical receipts and corrections remain in Billing. |

## Migrations and rollback

The launcher runs the existing Billing migrations on an empty local database through `pilot:bootstrap`, seeds synthetic retail rows, then runs `pilot:migrate` and the demo seed. The transaction in `commerce/api/billing/database.ts` installs the commerce migrations and ordered `commerce/pilot/*.sql` under a lock, verifies recorded hashes and skips previously applied files. The new `009_workspace.sql` adds staff administration, reconciliation visibility, staff names for the ledger and a cashier preview function. The hosted migration chains remain unchanged.

Use the verification command below to rehearse installation and both restores. Before any eventual cutover, preserve a consistent database snapshot and media copy. A pre-integration restore is viable only before accepting new writes. After writes, pause both channels, reconcile and replay orders, stock, payments and media before switching writers. Keep Atelier available.

## Verification

Run these commands in order from the repository root after installing dependencies.

```sh
(cd commerce && npx playwright install chromium)
node_modules/.bin/tsc --noEmit
bash commerce/scripts/regression.sh
LC_STOREFRONT_DIST="$PWD/storefront/dist" npm --prefix commerce run verify
LC_DEMO_TEST=1 bash commerce/scripts/local.sh
```

| Local check | Result |
| --- | --- |
| Builds and type checks | Billing, commerce, customer storefront and management bundle passed. Targeted Billing lint passed. |
| Billing | 163 tests passed using a fresh local PostgreSQL instance. |
| Reused ecommerce tests | 30 backend unit, 105 backend integration, 6 workbook and 12 customer browser tests passed. Covered customer isolation, registration controls, recovery, pagination, checkout interruption and invoice downloads. |
| Shared database | 19 tests passed including desktop and mobile checkout, conflicting scans, same-channel races, expiry, cancellation, partial cancellation, return inspection, exchanges, refund and payment safeguards, roles and batch retries. Each of eight simultaneous last-piece races and both forced lock orders had exactly one winner. |
| Migration rehearsal | Retail rows and sequence values matched before and after installation. Pre-integration and combined restores matched their snapshots. Full and thumbnail media matched. Zero stock balance differences on restore. |
| Integrated Chromium walkthrough | Opened all 15 sections. Changed and revoked staff access, paused and reopened local intake, uploaded a photo, published the sample with a separate price, ordered on a mobile viewport and saw POS reject the reserved barcode. Confirmed, downloaded invoice and packing documents, verified the barcode, dispatched and saw tracking and zero remaining stock. Recorded payment, submitted a return, checked stock stayed unavailable until inspection, then verified restock and refund. |
| Integrated Excel browser test | On a narrow viewport, retried a failed photo upload and recovered a lost commit response. Verified one draft and one physical unit, approved bulk publication, checked storefront visibility, unpublished and confirmed removal. |

These checks used synthetic data and browser-entered scans. Navigation was checked for every section. The walkthrough did not exercise every possible administrative edit or physical device.

## Before production

Verify hosted authentication and staff provisioning, customer session and recovery delivery, approved checkout, tax and delivery settings, persistent media backups, historical order and invoice mapping and actual counted shelf labels. Test physical barcode print alignment and scanner input on shop hardware. Rehearse rollback with real data volumes and monitoring. Production deployment and Atelier retirement require separate authorization.
