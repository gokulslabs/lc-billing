"""Import an authorized saved Purchase Entry List HTML page into Supabase.

By default, validate the source only. Apply migration 0049 first, then run
with --apply and the intended project's existing service-role environment.
Supply the expected source row count to guard against partial page exports.
"""

import argparse
import json
import os
import re
from datetime import datetime
from decimal import Decimal
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen


class PurchaseTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.cells = []
        self.cell = None
        self.legacy_id = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.cells = []
            self.legacy_id = None
        elif tag == "td":
            self.cell = []
        elif tag == "br" and self.cell is not None:
            self.cell.append("\n")
        elif tag == "a":
            href = dict(attrs).get("href", "")
            url = urlsplit(href)
            if url.path.rsplit("/", 1)[-1] == "purchaseentrydetails.php":
                self.legacy_id = int(parse_qs(url.query)["id"][0])

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            self.cells.append("".join(self.cell).strip())
            self.cell = None
        elif tag == "tr" and self.legacy_id is not None:
            self.rows.append(parse_receipt(self.legacy_id, self.cells))


def parse_receipt(legacy_id, cells):
    if len(cells) != 8 or legacy_id <= 0:
        raise ValueError(f"Invalid receipt row {legacy_id}")
    _, date, code, group, product, quantity, numbers, _ = cells
    count, unit = quantity.replace(",", "").rsplit(maxsplit=1)
    count = Decimal(count)
    range_parts = numbers.upper().split()
    if not range_parts and count == 0:
        first, last = "", ""
    elif len(range_parts) == 2:
        first, last = range_parts
    else:
        raise ValueError(f"Invalid inventory range for receipt {legacy_id}")
    if (
        not code
        or unit not in {"NO", "MT"}
        or not count.is_finite()
        or count < 0
        or count >= 10**9
        or count != count.quantize(Decimal("0.001"))
        or (
            range_parts
            and (
                not all(re.fullmatch(r"IN\d+", value) for value in (first, last))
                or (
                    int(first[2:]) > int(last[2:])
                    and last != "IN0000000"
                )
            )
        )
    ):
        raise ValueError(f"Invalid receipt data for receipt {legacy_id}")
    return {
        "legacy_id": legacy_id,
        "purchased_on": datetime.strptime(date, "%d-%m-%Y").date().isoformat(),
        "product_code": code.upper(),
        "group_name": group,
        "product_name": product,
        "quantity": str(count),
        "unit": unit,
        "first_inventory_no": first,
        "last_inventory_no": last,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("html", type=Path)
    parser.add_argument("--expected", type=int, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    table = PurchaseTable()
    table.feed(args.html.read_text(encoding="utf-8-sig"))
    ids = {row["legacy_id"] for row in table.rows}
    if args.expected <= 0 or len(table.rows) != args.expected or len(ids) != args.expected:
        raise SystemExit(f"Expected {args.expected} receipts, found {len(table.rows)} rows and {len(ids)} IDs.")
    print(f"Validated {len(ids)} distinct legacy receipts.")
    if not args.apply:
        return

    url = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    headers = {
        "apikey": key,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }
    if not key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {key}"
    endpoint = f"{url}/rest/v1/legacy_purchase_receipts?on_conflict=legacy_id"
    # A single request makes the receipt import atomic.
    request = Request(endpoint, data=json.dumps(table.rows).encode(), headers=headers, method="POST")
    with urlopen(request, timeout=120) as response:
        if response.status != 201:
            raise RuntimeError(f"Unexpected import response: {response.status}")
    print(f"Imported {len(ids)} legacy receipts.")


if __name__ == "__main__":
    main()
