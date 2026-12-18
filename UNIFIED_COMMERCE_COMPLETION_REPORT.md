# Ladies Collections | Unified commerce

**One Billing repository on `codex/unified-commerce`.** Billing started at `50746a4`, including the shared-stock backend from `4585ff3`. The source was LC Landing at `0d56bb6` on `codex/lc-engineering`. Its worktree was left untouched. The Billing repository contains the code needed to build and run the storefront, API and staff workspace independently. The approved Supabase migration is installed. Hosting, public registration, checkout and payment settings are unchanged.

## Existing Billing database

The [lc-ledger project](https://supabase.com/dashboard/project/anugsuqvsnwdlsocpkil) now contains migration `20261218171547` named `lc_unified_commerce`. All 22 SQL file checksums matched the locally rehearsed bundle. Added 44 tables and eight views in the private `commerce` schema. Three new triggers on Billing tables protect product units, physical pieces and invoice lines. Website listings reference the original Billing product UUID and counted pieces reference the physical inventory UUID.

| Live check | Before | After |
| --- | ---: | ---: |
| Products | 2,689 | 2,689 |
| Inventory rows | 11,720 | 11,720 |
| Invoices | 1,914 | 1,914 |
| Invoice lines | 4,385 | 4,385 |

These are counts. Full data and sequence comparisons ran on synthetic PostgreSQL only. At verification there were zero online listings, mapped pieces or orders. No demo users, products or orders were imported. Browser roles cannot use the private schema. The service role can call the guarded POS preview. The store permission role cannot log in.

**Still pending** — the hosted service is not activated. The local preview below uses disposable stock. No hosted application credentials were created and no real inventory has been offered for sale.

## Run the integrated local preview

Use Node 24, PostgreSQL 16 server and client tools, and a non-root shell. On this Mac the launcher adds the Homebrew paths. Install dependencies once for a fresh checkout.

```sh
cd /Users/gokul/Downloads/lc-billing
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/postgresql@16/bin:$PATH"
npm ci
npm --prefix commerce ci
npm --prefix storefront ci
```

From the Billing root, run the demo with the following command.

```sh
npm run demo:store
```

The launcher uses an installed PostgREST or downloads a checksum-verified local PostgREST 16.8 binary. It starts a private PostgreSQL cluster, local Auth fixture and PostgREST on loopback. Leave ports 3100, 3001, 54341 and 54342 free. Ctrl+C stops the demo and discards its database and uploaded media. Each fresh run starts with physical stock and no published products.

- Open [Billing](http://127.0.0.1:3100/admin-login). Sign in with `admin@example.test` and `Cotton-Mango!27`. Select **Catalogue → Online Store**.
- Open [the customer website](http://127.0.0.1:3100) or click **View storefront**. Customer sessions are separate. Guest checkout works with the synthetic Mumbai delivery area, for example PIN `400001`.
- **Staff access** uses Billing roles and existing access levels. Admins manage catalogue, finance and settings. Grant `staff@example.test` inventory viewing or inventory plus orders and fulfillment. Try it in a private window with the same demo password. Revoking access blocks subsequent requests. Masters are excluded. These are disposable users for the local Auth fixture only.

## Publish an item

1. Create products, receive purchases and print labels through Billing as usual. The demo has already received sample stock. In **Online Store → Products → List Billing product**, select **Rose cotton kurta** (`SPR-002`).
2. Choose **Kurtas** and **Spring**, enter size M and colour Rose, and check `IN7012347`. Keep the Billing price of ₹1,250 or set an online price such as ₹1,395. Select **Create online draft**.
3. Fill in description, composition, care, dispatch and size information. Add a photo and its description. Review the gallery and variants, then **Publish product**. Open [Collections](http://127.0.0.1:3100/collections) or [the published item](http://127.0.0.1:3100/product/spr-002). Update, unpublish or archive through the product editor.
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
| API and identity | Billing serves the shopper routes at the site root and the workspace at `/admin/online-store`. Its private Fastify service checks staff tokens against Billing Auth and verifies roles, staff grants and archive status. The demo uses an isolated Auth fixture. Customer operations retain cookie sessions. Shared contracts are checked byte-for-byte by the regression runner. |
| Stock | One PostgreSQL database. A listing references the original Billing product UUID. Each mapped SKU links to exact physical rows. Available stock equals eligible on-hand pieces less reservations and allocations. Checkout creates the order and locks stock in one transaction. POS preview reports reserved labels and the database rejects a racing sale at commit. Dispatch deducts once, expiry and cancellation release once, and inspection controls restocking. Original costs and channel ledgers remain intact. |
| Scope | Only individually counted, costed whole pieces are eligible. Shared labels, measured fabric, overlapping historical ranges, split stock and unresolved receipt or invoice conflicts stay out of online stock. All physical receipts and corrections remain in Billing. |

## Migrations and rollback

The launcher runs the existing Billing migrations on an empty local database through `pilot:bootstrap`, seeds synthetic retail rows, then runs `pilot:migrate` and the demo seed. The transaction in `commerce/api/billing/database.ts` installs the commerce migrations and ordered `commerce/pilot/*.sql` under a lock, verifies recorded hashes and skips previously applied files. The new `009_workspace.sql` adds staff administration, reconciliation visibility, staff names for the ledger and a cashier preview function. The [first-install generator](commerce/scripts/supabase-migration.mjs) reuses the same SQL without running bootstrap or seeds. Verification applies it inside a transaction, forces rollback, compares the snapshot, reinstalls and checks the hashes. A second first-install attempt fails if the schema or role already exists. The approved project has already received this bundle. Do not rerun it there.

Use the verification command below to rehearse installation and both restores. Before any eventual cutover, preserve a consistent database snapshot and media copy. A pre-integration restore is viable only before accepting new writes. After writes, pause both channels, reconcile and replay orders, stock, payments and media before switching writers. Keep Atelier available.

## Verification

Run these commands in order from the repository root after installing dependencies.

```sh
(cd commerce && npx playwright install chromium)
node_modules/.bin/tsc --noEmit
bash commerce/scripts/regression.sh
LC_STOREFRONT_DIST="$PWD/storefront/dist" npm --prefix commerce run verify
LC_DEMO_TEST=1 npm run demo:store
```

| Local check | Result |
| --- | --- |
| Builds and type checks | Billing, commerce, customer storefront and management bundle passed. Targeted Billing lint passed. |
| Billing | 166 tests passed using a fresh local PostgreSQL instance. |
| Reused ecommerce tests | 31 backend unit, 105 backend integration, 6 workbook and 12 customer browser tests passed. Covered customer isolation, registration controls, recovery, pagination, checkout interruption and invoice downloads. |
| Shared database | 19 tests passed including desktop and mobile checkout, conflicting scans, same-channel races, expiry, cancellation, partial cancellation, return inspection, exchanges, refund and payment safeguards, roles and batch retries. Each of eight simultaneous last-piece races and both forced lock orders had exactly one winner. |
| Migration rehearsal | Retail rows and sequence values matched before and after installation. Pre-integration and combined restores matched their snapshots. Full and thumbnail media matched. Zero stock balance differences on restore. |
| Integrated Chromium walkthrough | Opened all 15 sections. Changed and revoked staff access, paused and reopened local intake, uploaded a photo, published the sample with a separate price, ordered on a mobile viewport and saw POS reject the reserved barcode. Confirmed, downloaded invoice and packing documents, verified the barcode, dispatched and saw tracking and zero remaining stock. Recorded payment, submitted a return, checked stock stayed unavailable until inspection, then verified restock and refund. |
| Integrated Excel browser test | On a narrow viewport, retried a failed photo upload and recovered a lost commit response. Verified one draft and one physical unit, approved bulk publication, checked storefront visibility, unpublished and confirmed removal. |

These checks used synthetic data and browser-entered scans. Navigation was checked for every section. The walkthrough did not exercise every possible administrative edit or physical device.

## Before production

Run `npm run build:store` after installing all three packages in this repository. The hosted run configuration is separate from `demo:store`. The following setup is prepared for a later authorized deployment.

- Billing and the private Fastify process must share the exact HTTPS `PUBLIC_ORIGIN`. Configure Billing with `LC_COMMERCE_ORIGIN=http://127.0.0.1:3001` and serve its normal built server. The API runs on loopback port 3001 with `storefront/` as working directory and `node ../commerce/dist-api/server.js`. Use the existing Billing Supabase URL, project ID and publishable key for staff authentication.
- Prepare a restricted `lc_billing_store` session login with permission to assume the non-login role `lc_pilot_api`. Provide its server-only `LC_BILLING_DATABASE_URL` for the existing project's direct PostgreSQL endpoint or Mumbai session pooler on port 5432. Only verified TLS is accepted. Set `LC_SUPABASE_CA` to the trusted PEM if needed. Keep personal management tokens out of app configuration.
- For a catalogue-only rehearsal use `LC_DEPLOYMENT_PROFILE=production`, `SERVE_STOREFRONT=1`, `LC_CATALOG_ONLY=1`, closed intake and registration, an absolute persistent `MEDIA_DIR` and a separate random 32-byte hex `LC_GUEST_ORDER_SECRET`. Omit live finance, checkout, invoice and delivery configuration in this mode.

Verify hosted authentication and staff provisioning, customer session and recovery delivery, approved checkout, tax and delivery settings, persistent media backups, historical order and invoice mapping and actual counted shelf labels. Test physical barcode print alignment and scanner input on shop hardware. Rehearse rollback with real data volumes and monitoring. Production deployment and Atelier retirement require separate authorization.
