# LC Billing and Online Store production audit

19 December 2026 · Railway and Supabase read-only checks · Local branch `codex/unified-commerce` based on `f624bfd`

**Billing — hold unconditional client handover.** The tested sales and tailoring flows worked. Count the 143 priority stock numbers, resolve the remaining reconciliation differences, release the local permission fixes and complete a counter test with staff and hardware.

**Online Store — hold public launch.** The integrated synthetic order passed. Live checkout accepts COD requests, but the live store has no listings or assigned stock. Contact and policy content is missing. The configured zero-day windows prevent normal returns and exchanges.

## How to read the results

PASS applies to the check described. Live checks used the authenticated admin interface, public endpoints and read-only counts. All writes ran on disposable local PostgreSQL with synthetic accounts and media. Browser tests used Chromium desktop and phone-sized viewports. Each of the 12 live Billing sidebar destinations and 15 store sections opened. Some workflows were verified through PostgreSQL or API tests. Opening a screen alone does not establish that every action works. No production edits, migration, deployment, real sale, refund or message was made.

## Production findings and fixes

| Status | Severity | Reproduce and resolve |
|---|---|---|
| FAIL | High | Open Reports → More reports → Inventory mismatch. The report found 260 distinct numbers where on-hand quantity differs from receipts less non-cancelled billed quantity. **143** have available stock despite billed quantity at least equal to receipts. **7** more have positive quantity with sold status. **110** have other discrepancies. Count the first 143 before selling or mapping them online. Match original receipts, returns, adjustments and old records before correcting any balance. These are exceptions to investigate, not proof of duplicate sales. |
| FAIL | Medium | Search Billing Products for FB-0001 and SR-0153. The live scan found 56 and 2 rows respectively. Match by product ID and physical label. Resolve legacy codes with the shop before imports. Keep printed labels and historical references intact. |
| FAIL | Launch blocker | Open Online Store → Products and Inventory, then view the public catalogue. There are 2,576 Billing catalogue candidates, zero online listings, mapped pieces, media assets or online orders. Count and map eligible pieces, publish approved products with photos, then verify availability from a customer device. |
| FAIL | High | Read Store settings and the public storefront configuration. Contact email, phone, address, hours, delivery, return, terms and privacy text are empty. Add approved information and verify the customer pages. Return and exchange windows are both 0 days. Fulfilment rejects ordinary requests at 0. Confirm whether this is intentional before the first order, since terms are captured at checkout. |
| FAIL on deployed revision · PASS locally | Medium | In Team → staff module access, Online Store appeared as an option although the Billing API rejects that key. The local fix limits checkboxes to valid Billing modules. Saving succeeded. Manage online grants in Online Store → Staff access. |
| FAIL on deployed revision · PASS locally | Medium | Sign in as an assigned Master and open an order. Before the fix the browser requested reports, expenses, queue and order billing during loading. The server denied those requests. No financial disclosure was observed. The local fix uses resolved permissions before fetching. Retest showed only assigned work and no money or billing requests. |
| FAIL on deployed revision · PASS locally | Low | Give a staff login only Overview. Shortcuts previously pointed to inaccessible modules. The local dashboard now gates links and data loads. A direct store visit without access returned to Overview. |
| FAIL in original tests · PASS locally | Low | Both integrated browser scripts expected a visible store link. They now check that it is hidden, open the authorized route directly, and exercise the workflows. Added permissions and assigned-order regression coverage. |

The local stock worksheet groups all 260 numbers by review priority and separates pieces from metres. Its first group contains 142 piece-based rows and one measured row. The mismatch formula does not reconstruct every historical event. Do not bulk-delete, renumber or zero these rows.

## Billing results

| Feature | Status | Evidence |
|---|---|---|
| Admin, staff and Master login, module permissions | PASS | Existing live admin session and isolated logins. Tested module save, restricted access, assigned-order privacy and server-side denial. |
| Overview and dashboard | PASS | Live charts opened. Restricted queries and links checked locally. |
| Products, categories and numbering | PASS | Created a synthetic product with an automatic code. Concurrent code allocation, manual duplicate prevention and category relationships tested. Legacy duplicates remain above. |
| Inventory, receipts and barcodes | PASS | Received two pieces. Label preview and online picker agreed on IN7012352 and IN7012353. One-piece preview, three copies of a fabric label, Excel download and receipt replay passed. |
| Stock verification | PASS | Started a local count, recorded a scan, checked verified and shortage views. |
| Invoices, edits, discounts and payment | PASS | Posted ₹850 less ₹50, collected ₹800 cash. Edited only rate and discount to ₹900 and ₹100. Net remained ₹800. Tested overpayment rejection, retry, replacement and cancellation. |
| POS returns | PASS | Confirmed return brought quantity from zero to one with original ₹210 cost. Collection history remained intact. Returning merchandise does not itself send money. Duplicate and simultaneous returns tested. |
| Customers | PASS | Created a card, searched, linked tailoring work, checked duplicate matching and customer history. |
| Tailoring and measurements | PASS | Saved and reopened manual bill TEST-782. Database confirmed Imran and ₹123. Edited an existing customer measurement and reopened it. Tested linked tailoring invoices and preserved snapshots. |
| Expenses and attendance | PASS | Saved ₹24.50 and verified after reload and in reports. Marked attendance and checked persistence. |
| Team and settings | PASS | Saved module access and checked staff isolation. Opened garment, measurement and process settings. |
| Reports | PASS | Opened all 14 standard report choices locally including collections, returns, dues and inventory mismatch. Sample sales less expenses matched ₹100 − ₹24.50 = ₹75.50. |
| Live inventory and invoice number uniqueness | PASS | Compared trimmed, case-normalized identifiers across 11,720 inventory rows and 1,914 invoices. No blanks or repeated numbers. This cannot verify physical stickers. |
| Actual hardware, staff onboarding and exhaustive actions | UNVERIFIED | Check scanner input, printed barcode fit and re-scan, receipt printer, real staff devices, login recovery delivery and any messaging. Every setting mutation, destructive action, export and historical financial total was not exercised. |

## Online Store and integration results

| Feature | Status | Evidence |
|---|---|---|
| Dashboard, hidden navigation and direct route | PASS | Live sidebar omitted Online Store. Authorized /admin/online-store opened. Tested staff grant, limited views and revocation locally. |
| Products, categories and collections | PASS | New Billing product and labels appeared in the online picker. Created, published and archived synthetic groupings. Separate SKU sizes and prices tested. |
| Photos, pricing, publishing and editorial content | PASS | Uploaded image, changed online price, published, revised and unpublished. API tests covered optimized campaign images, media cleanup and access to drafts. |
| Storefront, sessions, cart, wishlist and recovery | PASS | Desktop/mobile tests covered pagination, back navigation, interrupted requests, guest merge, password reset and customer isolation. |
| Checkout, orders and reservations | PASS | Mobile order reserved a real synthetic label. POS and shopper races in both lock orders and eight independent races produced one winner. Replayed requests, lost responses, expiry and cancellation tested. |
| Scan, pack, dispatch and tracking | PASS | Confirmed, downloaded invoice, entered assigned barcode, packed, dispatched and updated tracking. Wrong scans rejected. One deduction and original cost verified. |
| Returns, exchanges and refunds | PASS | Under enabled synthetic policies, inspection controlled resale. Tested partial cancellation, replacement barcode, refund and concurrency. Live policy limitation above. |
| Finance and invoices | PASS | Manual payment, balances, refund limits, original channel ledger, distinct immutable invoices and PDF access tests passed. |
| Promotions, customers and fittings | PASS | Created and enabled a coupon. Tested redemption limits, directory search, order history, CSV export, private measurements, concurrent bookings and cancellations. |
| Imports and media | PASS | Excel/photo retry, preview validation, duplicate batches, lost responses and stock replay tested. |
| Store settings, reports and audit history | PASS | Paused and resumed synthetic intake, checked checkout status, reports, taxonomy and coupon audit records. |
| Live shopper purchase, delivery, payout and historical parity | UNVERIFIED | No live purchase or money movement. No populated catalogue to reconcile. Registration disabled. Real notification delivery, external payment gateway, carrier events, historical Atelier parity and production load remain unverified. |

## Deployment and verification

| Check | Status | Evidence or next step |
|---|---|---|
| GitHub main and Railway | PASS | Local base, remote main and Railway SUCCESS matched `f624bfd0d40c705a83ace4caccadfd53f726bfd7`. The permission fixes and new browser checks are local only. |
| Production health | PASS | Billing health and readiness, commerce readiness, storefront, product API, login page and checkout status responded successfully. Unauthenticated Billing and store staff requests returned 401. Sampled Railway logs showed startup output and no confirmed crash. This was a point-in-time check. |
| Shared database | PASS | Billing server and browser use Supabase `anugsuqvsnwdlsocpkil`. The restricted commerce connection read Billing catalogue candidates and commerce tables in the same project. Zero online reconciliation differences with an empty shelf provides no live sales evidence. |
| Live settings | PASS | Checkout and COD enabled. India region, ₹250 delivery, free at ₹2,500 or more, 30-minute holds and 10-minute quotes. Merchandise and delivery tax rates configured at zero. Confirm tax and invoice details with the owner before listing. |
| Migration and rollback rehearsal | PASS | Fresh PostgreSQL installation, migration hash checks, rollback and restore matched synthetic tables, sequences and media. Live schema exposed the expected tailoring, Master, price edit and measurement functions and columns. |
| Full live migration history, backups and recovery | UNVERIFIED | The runtime database role cannot read migration history. Compare deployment hashes with a migration-owner account and verify a separate restore before cutover. No production rollback attempted. |
| Test and build runs | PASS | 340 automated cases, plus the integrated workflow and targeted browser checks. Production builds and TypeScript checks succeeded. |

### Repeating the automated checks

- `bash commerce/scripts/regression.sh` ran 166 Billing tests, 6 workbook tests and 12 storefront browser tests.
- `LC_STOREFRONT_DIST="$PWD/storefront/dist" npm --prefix commerce run verify` ran 19 shared-stock tests, 31 unit tests and 105 API integration tests. This ran before the UI changes. No commerce API or migration logic changed.
- `node_modules/.bin/tsc --noEmit` and `LC_DEMO_TEST=1 bash commerce/scripts/local.sh` check Billing types, build the local application, exercise staff and shopper workflows, and run one additional integrated import test. The final rebuilt demo, workflow and import test also passed individually.
- Browser testing used local synthetic authentication. It does not verify live password delivery, touch devices, the printer or scanner. Recheck the corrected access flows after deployment. Run a supervised till exercise with authorized test stock before handover.

### Release order

1. Review the stock worksheet with the shop. Resolve exceptions against the original records and count the shelf. Never use the duplicated catalogue codes alone to match stock.
2. Review and deploy the local fixes, then check live staff and Master accounts, a printer and scanner, and the till. Rotate any access tokens previously shared in chat.
3. Keep the store sidebar hidden until the client approves launch. Finalize contact, policies, tax, returns and invoice details. Populate a counted shelf and run a separately authorized live order through fulfilment and reconciliation before widening availability.
