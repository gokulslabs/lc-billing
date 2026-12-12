# Historical reconciliation, 11 December 2026

The live purchase comparison used **Purchase Entry List** on the old site and **Purchases** on the new site, with the same date range (1 January 2000 to 11 December 2026). The other checks matched available source archives against the configured application database.

| Records | Source coverage | Result |
| --- | --- | --- |
| Invoices | 1,730 archived bills | All bill numbers and invoice dates matched. Line items, payments, totals and newer old-site records still require comparison. |
| Tailoring | 2,394 archived orders | All order numbers and order dates matched. Measurements, payments, delivery details and newer old-site records still require comparison. |
| Products | 2,554 rows in the October catalogue export | All 2,498 distinct normalized product codes were present. Reused codes require a separate comparison by product name and group. |
| Customers | 2,219 rows in the October customer export | Nine of 2,162 distinct name, phone and book-number combinations did not match. Four had a matching name and phone. The remaining five require identity review before importing a card. |
| Expenses | 510 rows in the November source archive | All 510 matched by date, sheet and normalized source cells, including duplicate rows. Other periods were outside the available expense source. |
| Purchase entries | All rows visible in both sites for the range above | 3,019 old rows and 2,750 new rows. See the differences below. |

## Purchase entries

The new site builds its purchase list by grouping stock rows by their local creation date, product, supplier and bill number. The old site keeps each receipt's own identity. This produces different counts and prevents a row count alone from identifying which receipts need to be restored.

- The old site shows 975 entries in 2025 and 2,044 in 2026. The new site shows 925 and 1,825, respectively.
- Ten product codes appear only in the old purchase list, across eleven rows: SS-0612, SS-0613, SS-0614 (two rows), SS-0615, SS-0616, SS-0617, SS-0618, SS-0619, SS-0620 and ST-0247. Another 159 codes have fewer purchase rows on the new site. No product code has more on the new site.
- For 1–11 December the old site shows 64 entries and the new one shows 59. For example, SS-0636 has two old receipts for 6 and 3 pieces on 7 December. The new list shows one 9-piece entry dated 10 December. SS-0641, SS-0643 and NS-0083 also appear in one grouped row each on the new site where they had multiple old entries.
- The old purchase detail pages show a rate for sampled receipts. The new purchase rows show cost as “Not recorded” for those samples. The source field is labelled **Rate**, and its meaning must be verified before mapping it to **Cost**.

Restoring purchase parity requires a source export with one row per receipt, including its legacy ID, date, product, quantity, inventory number range and rate. Retain the legacy ID on import so separate purchases can be displayed and the import can be rerun without creating duplicates.

## Record details and purchase import

The purchase list can display imported legacy receipts by source ID and date. Importing receipts leaves current inventory quantities and the Add Stock workflow intact. If the migration has yet to run, the purchase list continues to show the existing grouped entries.

Apply migration `0049_legacy_purchase_receipts.sql`, then validate a complete saved copy of the old Purchase Entry List using `python3 scripts/import-legacy-purchases.py <saved-page.html> --expected 3019`. Run the same command with `--apply` and the application's existing server database environment to import those receipts. The October HTML archive validated at 2,855 rows and is an earlier snapshot. The source page may include a session ID, so keep the saved copy outside version control.

The detailed archive check matched all 11 invoice payments and 31,562 of 31,566 filled tailoring measurements. Of 4,058 bill lines, 811 did not match exactly on invoice number, inventory number, quantity, rate and amount. These differences require comparison against current legacy details before changing a posted bill or a customer's measurements.

## 12 December 2026 production catch-up

The final comparison found three records added on the old site after the preceding import. Production now contains invoice `26271211` (one line, INR 550, no payment recorded), stitching order `2564` (17 filled measurements), and a separate customer card for legacy ID `2414`. Order `2564` is linked to that customer card. The invoice keeps the customer shown on its own source receipt.

The import was applied in one database transaction. Readback verified the customer fields, order fields, all 17 measurement labels and values, and the invoice line and payment count. The historical invoice line retains the source item reference and has no stock link. The production audit records the import as `legacy_source_missing_record_import`.

The follow-up reconciled customer details on 20 archived stitching orders and four invoice receipts by linking each to the separate existing card whose fields matched the live old record. Customer card `53` was corrected separately after confirming its details on old stitching order `37`. Production readback verified all 24 links and the corrected card. The operation is recorded as `legacy_source_contact_reconciliation` in the production audit.
