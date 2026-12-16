import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env["LC_TEST_DATABASE_URL"] ?? "";
const allowed =
  Boolean(url) && !/supabase\.co|anugsuqvsnwdlsocpkil/i.test(url) && /\/lc_test(\?|$)/.test(url);

describe.skipIf(!allowed)("invoice database integrity", () => {
  const sql = postgres(url, { max: 1 });

  beforeAll(async () => {
    await sql.unsafe(`
      drop schema if exists public cascade;
      create schema public;
      drop schema if exists auth cascade;
      create schema auth;
      create table auth.users (
        id uuid primary key,
        email text,
        raw_user_meta_data jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    `);
    for (const role of ["anon", "authenticated", "service_role"]) {
      await sql.unsafe(`
        do $$ begin
          if not exists (select 1 from pg_roles where rolname = '${role}') then
            create role ${role} nologin;
          end if;
        end $$;
      `);
    }
    const dir = join(process.cwd(), "drizzle/migrations");
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    for (const file of files) {
      if (file === "0036_customer_tailoring_records.sql") {
        await sql.unsafe(`
          with customer as (insert into customers (name) values ('Imported tailoring customer') returning id)
          insert into stitching_orders (customer_id, order_no, ordered_on, delivery_on, status, checkout_billable)
          select id, 'IMPORTED-REFERENCE', '2026-10-01', '2026-10-20', 'PENDING', false from customer;
          insert into stitching_order_measurements (order_id, label, value, sort_order)
          select id, 'WAIST', '34+2', 0 from stitching_orders where order_no = 'IMPORTED-REFERENCE';
        `);
      }
      await sql.unsafe(readFileSync(join(dir, file), "utf8"));
    }
  }, 60_000);

  afterAll(async () => {
    await sql.end();
  });

  it("limits master accounts to assigned orders and selected modules", async () => {
    await sql.begin(async (tx) => {
      await tx.unsafe("insert into auth.users(id,email,raw_user_meta_data) values ('11111111-1111-4111-8111-111111111111','qa-master@example.test','{\"account_type\":\"customer\"}')");
      await tx.unsafe("insert into employees(id,full_name,email,department) values ('11111111-1111-4111-8111-111111111111','QA Master','qa-master@example.test','TAILORING')");
      await tx.unsafe("insert into user_roles(user_id,role) values ('11111111-1111-4111-8111-111111111111','master')");
      await tx.unsafe("insert into staff_module_access(user_id,module_keys,master_id) select '11111111-1111-4111-8111-111111111111',array['stitching'],id from tailoring_masters where name='Adil'");
      await tx.unsafe("insert into customers(id,name) values ('22222222-2222-4222-8222-222222222222','QA master customer')");
      await tx.unsafe("insert into stitching_orders(customer_id,order_no,master_id) select '22222222-2222-4222-8222-222222222222','QA-MASTER-' || name,id from tailoring_masters where name in ('Adil','Imran')");
      const checks = await tx.unsafe("select shop_can_read_module('11111111-1111-4111-8111-111111111111','stitching') as stitching, shop_can_read_module('11111111-1111-4111-8111-111111111111','sales') as sales");
      expect(checks[0]).toEqual({ stitching: true, sales: false });
      await tx.unsafe("insert into user_roles(user_id,role) values ('11111111-1111-4111-8111-111111111111','staff')");
      const dual = await tx.unsafe("select shop_can_read_module('11111111-1111-4111-8111-111111111111','sales') as sales");
      expect(dual[0]).toEqual({ sales: false });
      const scope = await tx.unsafe("select shop_can_read_tailoring('11111111-1111-4111-8111-111111111111',id) as allowed, order_no from stitching_orders where order_no like 'QA-MASTER-%' order by order_no");
      expect(scope).toEqual([
        { order_no: "QA-MASTER-Adil", allowed: true },
        { order_no: "QA-MASTER-Imran", allowed: false },
      ]);
      await tx.unsafe("create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$");
      await tx.unsafe("grant usage on schema auth to authenticated");
      await tx.unsafe("grant usage on schema public to authenticated");
      await tx.unsafe("grant select on stitching_orders to authenticated");
      await tx.unsafe("select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true)");
      await tx.unsafe("set local role authenticated");
      const visible = await tx.unsafe("select order_no from stitching_orders where order_no like 'QA-MASTER-%'");
      expect(visible).toEqual([]);
      await tx.unsafe("reset role");
    });
  });

  it("reserves inventory numbers after deletion and renumbering and skips historical ranges", async () => {
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name) values ('QAR', 'Reservation tests') returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (code, name, group_id, unit, price)
      values ('QAR-1', 'Test product', ${group!.id}, 'NO', 100) returning id
    `;
    const insert = (number: string) => sql<{ id: string }[]>`
      insert into inventory_items (inventory_no, product_id, quantity, received_quantity, status)
      values (${number}, ${product!.id}, 1, 1, 'available') returning id
    `;
    const [stock] = await insert("QA-RESERVE-A");
    await sql`update inventory_items set inventory_no = 'QA-RESERVE-B' where id = ${stock!.id}`;
    await sql`delete from inventory_items where id = ${stock!.id}`;
    await expect(insert(" qa-reserve-a ")).rejects.toMatchObject({ code: "23505" });
    await expect(insert("QA-RESERVE-B")).rejects.toMatchObject({ code: "23505" });
    const results = await Promise.allSettled([insert("QA-RACE"), insert(" qa-race ")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);

    const [counter] = await sql<{ first: string; last: string; following: string }[]>`
      select prefix || lpad((last_number+1)::text, digits, '0') as first,
        prefix || lpad((last_number+2)::text, digits, '0') as last,
        prefix || lpad((last_number+3)::text, digits, '0') as following
      from inventory_number_counter where singleton
    `;
    await sql`insert into legacy_purchase_receipts
      (legacy_id, purchased_on, product_code, group_name, product_name, quantity, unit, first_inventory_no, last_inventory_no)
      values (999999, '2026-01-01', 'QAR-1', 'Test', 'Test', 2, 'NO', ${counter!.first}, ${counter!.last})`;
    await expect(insert(counter!.first)).rejects.toMatchObject({ code: "23505" });
    const allocated = await sql<{ inventory_no: string }[]>`
      select inventory_no from shop_add_stock(${product!.id}, 1, 1, null, null, null)
    `;
    expect(allocated).toEqual([{ inventory_no: counter!.following }]);
  });

  it("allocates 12 concurrent product codes and rejects duplicate manual inserts and edits", async () => {
    const [group] = await sql<
      { id: string }[]
    >`insert into product_groups (code,name) values ('QAX', 'Allocation') returning id`;
    const pool = postgres(url, { max: 12 });
    const create = (code: string | null) => pool<{ id: string; code: string }[]>`
      insert into products (name, code, group_id, unit, price)
      values ('Sample', ${code}, ${group!.id}, 'NO', 100) returning id, code`;
    try {
      await create("QAX9999");
      const rows = await Promise.all(Array.from({ length: 12 }, () => create(null)));
      expect(rows.map(([row]) => row!.code).sort()).toEqual(
        Array.from({ length: 12 }, (_, index) => `QAX-${10000 + index}`),
      );
      await expect(create(" qax-10000 ")).rejects.toMatchObject({ code: "23505" });
      await expect(
        sql`update products set code = 'qax-10000' where code = 'QAX-10001'`,
      ).rejects.toMatchObject({ code: "23505" });
      const manual = await Promise.allSettled([create("QAX-MANUAL"), create(" qax-manual ")]);
      expect(manual.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });

  it("matches a nonblank book and name or shared phone but excludes the current card", async () => {
    const [card] = await sql<
      { id: string }[]
    >`insert into customers(name,book_no,phone) values ('Sample  Buyer','QA-001','999001') returning id`;
    const [matches] = await sql`select
      shop_customer_duplicate('sample BUYER',' qa-001 ','',null) as card,
      shop_customer_duplicate('Someone','','999001',null) as phone,
      shop_customer_duplicate('Someone','QA-001','',null) as other,
      shop_customer_duplicate('Sample Buyer','','',null) as blank,
      shop_customer_duplicate('Sample Buyer','QA-001','999001',${card!.id}) as self`;
    expect(matches).toEqual({ card: "card", phone: "phone", other: null, blank: null, self: null });
  });

  it("keeps paid returns separate from unpaid bills and return credits across summaries", async () => {
    const [buyer] = await sql<
      { id: string }[]
    >`insert into customers (name) values ('Returns test') returning id`;
    const [bill, returned] = await sql<{ id: string }[]>`
      insert into invoices(bill_no, billed_on, status, customer_id) values
      ('RET-CREDIT','2024-07-17','partial',${buyer!.id}),('RET-PAID','2024-07-17','paid',${buyer!.id}) returning id`;
    await sql`with category as (insert into product_groups (code,name) values ('RET','Returns test') returning id),
      item as (insert into products(name,code,group_id,unit,price) select 'Test','RET-01',id,'NO',100 from category returning id)
      insert into invoice_lines(invoice_id,product_id,inventory_no,quantity,rate,amount)
      select ${bill!.id},id,'RETURN-TEST',1,100,100 from item`;
    await sql`insert into payments(invoice_id,paid_on,mode,amount) values
      (${bill!.id}, '2024-07-17','UPI',40), (${bill!.id}, '2024-07-17','SALES RETURN',10),
      (${bill!.id},'2024-07-17','PENDING',50), (${returned!.id},'2024-07-17','UPI',90)`;
    const [result] = await sql<
      { due: { invoices: unknown[] }; pending: { pending: unknown[] } }[]
    >`select
      shop_day_close('2024-07-17',array['UPI','SALES RETURN']) as closing,
      shop_dashboard_summary('2024-07-17','2024-07-01') as dashboard,
      shop_due_report('2024-07-01',false,0,null) as due,
      shop_pending_report('2024-07-01',false,0,null) as pending,
      shop_business_analytics('2024-07-17','2024-07-17')->'summary' as business,
      shop_advanced_analytics('2024-07-17','2024-07-17')->'summary' as advanced,
      (select collected::int from shop_customer_totals(${buyer!.id})) as received`;
    expect(result).toMatchObject({
      closing: {
        collected: 130,
        returnCredit: 10,
        due: 50,
        refundDue: 90,
        pending: 50,
        modes: [{ mode: "UPI", amount: 130 }],
      },
      dashboard: { collections: 130, dueOnToday: 50 },
      business: { collected: 130 },
      advanced: { collected: 130, outstanding_balance: 50 },
      received: 130,
    });
    expect(result!.due.invoices).toContainEqual(
      expect.objectContaining({
        billNo: "RET-CREDIT",
        collected: 40,
        returnCredit: 10,
        balance: 50,
      }),
    );
    expect(result!.pending.pending).toContainEqual(
      expect.objectContaining({ billNo: "RET-CREDIT", paid: 40, returnCredit: 10, balance: 50 }),
    );
  });

  it("records the non-cash expense channel without changing cash or legacy columns", async () => {
    const [saved] = await sql<{ id: string }[]>`
      insert into expense_records (sheet, entry_date, details, noncash_method)
      values ('ledger', '2026-12-06', '{"cells":["Supplier","₹1,010.50","50","","X"]}', 'bank-transfer')
      returning id
    `;
    const [edited] = await sql`
      update expense_records
      set details = jsonb_set(details, '{cells,2}', '"70"')
      where id = ${saved!.id}
      returning noncash_method, details -> 'cells' ->> 1 as noncash, details -> 'cells' ->> 4 as linked_bill
    `;
    expect(edited).toEqual({
      noncash_method: "bank-transfer",
      noncash: "₹1,010.50",
      linked_bill: "X",
    });
    const [cleared] = await sql`
      update expense_records
      set details = jsonb_set(details, '{cells,1}', '"0.00"')
      where id = ${saved!.id}
      returning noncash_method
    `;
    expect(cleared).toEqual({ noncash_method: null });
    const [legacy] = await sql`
      insert into expense_records (sheet, entry_date, details)
      values ('ledger','2026-12-06','{"cells":["Historical expense","900",""]}')
      returning noncash_method
    `;
    expect(legacy).toEqual({ noncash_method: null });
  });

  it("supports one subcategory level and protects existing parent and product links", async () => {
    const [main] = await sql<{ id: string }[]>`
      insert into product_groups (name, code) values ('Main catalogue', 'CATMAIN') returning id
    `;
    const [other] = await sql<{ id: string }[]>`
      insert into product_groups (name, code) values ('Other catalogue', 'CATOTHER') returning id
    `;
    const [child] = await sql<{ id: string }[]>`
      insert into product_groups (name, code, parent_id)
      values ('Child catalogue', 'CATCHILD', ${main!.id}) returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (name, code, group_id, unit, price)
      values ('Categorized product', 'CATCHILD-1', ${child!.id}, 'NO', 100) returning id
    `;

    await expect(sql`
      insert into product_groups (name, code, parent_id)
      values ('Third level', 'CATTHIRD', ${child!.id})
    `).rejects.toMatchObject({ code: "23503" });
    await expect(sql`
      update product_groups set parent_id = ${other!.id} where id = ${main!.id}
    `).rejects.toMatchObject({ code: "23503" });
    await expect(sql`
      update product_groups set parent_id = id where id = ${other!.id}
    `).rejects.toMatchObject({ code: "23503" });
    await expect(sql`
      delete from product_groups where id = ${main!.id}
    `).rejects.toMatchObject({ code: "23503" });

    await sql`update product_groups set parent_id = ${other!.id} where id = ${child!.id}`;
    const [moved] = await sql<{ group_id: string; parent_id: string }[]>`
      select p.group_id, g.parent_id from products p join product_groups g on g.id = p.group_id
      where p.id = ${product!.id}
    `;
    expect(moved).toEqual({ group_id: child!.id, parent_id: other!.id });
  });

  it("reports product availability by SKU, size and category, without counting sold stock", async () => {
    const [main] = await sql<{ id: string }[]>`
      insert into product_groups (name, code) values ('Stock view test', 'STOCKVIEW') returning id
    `;
    const [child] = await sql<{ id: string }[]>`
      insert into product_groups (name, code, parent_id)
      values ('Stock view child', 'STOCKCHILD', ${main!.id}) returning id
    `;
    const [roll] = await sql<{ id: string }[]>`
      insert into products (name, code, group_id, unit, price, size_label)
      values ('Test fabric roll', 'ROLL-STOCK', ${child!.id}, 'MT', 110, '58 inch') returning id
    `;
    await sql`
      insert into products (name, code, group_id, unit, price)
      values ('Test shirt', 'SHIRT-STOCK', ${main!.id}, 'NO', 200)
    `;
    await sql`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${roll!.id}, 'IN9410001', 1.25, 'available'),
        (${roll!.id}, 'IN9410002', 1.5, 'available'),
        (${roll!.id}, 'IN9410003', 3, 'sold')
    `;
    async function list(search: string, group: string, status: string) {
      const [row] = await sql<{ data: unknown }[]>`
        select public.shop_stock_by_product(${search}, ${group}, ${status}, 1) as data
      `;
      return row?.data;
    }

    expect(await list("", main!.id, "all")).toMatchObject({
      total: 2,
      products: [
        {
          code: "ROLL-STOCK",
          size: "58 inch",
          availableQuantity: 2.75,
          unit: "MT",
          categoryName: "Stock view test",
          subcategoryName: "Stock view child",
        },
        { code: "SHIRT-STOCK", size: null, availableQuantity: 0, unit: "NO" },
      ],
    });
    expect(await list("58 INCH", child!.id, "available")).toMatchObject({
      total: 1,
      products: [{ code: "ROLL-STOCK", availableQuantity: 2.75 }],
    });
    expect(await list("", main!.id, "sold-out")).toMatchObject({
      total: 1,
      products: [{ code: "SHIRT-STOCK", availableQuantity: 0 }],
    });
    expect(await list("", child!.id, "sold-out")).toEqual({ total: 0, products: [] });
    const [access] = await sql<{ authenticated: boolean; server: boolean }[]>`
      select
        has_function_privilege('authenticated', 'shop_stock_by_product(text,uuid,text,integer)', 'execute') as authenticated,
        has_function_privilege('service_role', 'shop_stock_by_product(text,uuid,text,integer)', 'execute') as server
    `;
    expect(access).toEqual({ authenticated: false, server: true });
  });

  it("posts checkout and payment once, and rolls back a sale when another cashier takes stock", async () => {
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name) values ('CO', 'Checkout test') returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (code, name, group_id, unit, price)
      values ('CO-1', 'Test piece', ${group!.id}, 'NO', 100) returning id
    `;
    await sql`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${product!.id}, 'IN9330001', 1, 'available'),
        (${product!.id}, 'IN9330002', 1, 'available'), (${product!.id}, 'IN9330003', 1, 'available')
    `;
    const item = (inventoryNo: string) => ({
      inventoryNo,
      productId: product!.id,
      quantity: 1,
      rate: 100,
    });
    const checkout = {
      customer: { kind: "walk-in" },
      lines: [item("IN9330002")],
      discount: 10,
      total: 90,
      paymentMode: "UPI",
      received: 60,
    };
    const post = (
      key: string,
      data: {
        customer: Record<string, string>;
        lines: ReturnType<typeof item>[];
        discount: number;
        total: number;
        paymentMode: string;
        received: number;
      },
      client = sql,
    ) => client<{ id: string }[]>`
      select shop_checkout_invoice(${key}, ${JSON.stringify(data)}, null, current_date, ${client.json(data)}) id
    `;
    await sql.unsafe(`
      alter role service_role bypassrls;
      grant usage on schema public to service_role;
      grant select, insert, update on customers, invoices, invoice_lines,
        inventory_items, products, product_groups, payments to service_role;
    `);
    const [access] = await sql<{ allowed: boolean }[]>`
      select has_function_privilege('authenticated', 'shop_checkout_invoice(text,text,uuid,date,jsonb)', 'execute') allowed
    `;
    expect(access?.allowed).toBe(false);
    const other = postgres(url, { max: 1 });
    try {
      const winner = await sql.begin(async (tx) => {
        await tx`set local role service_role`;
        return tx<{ id: string }[]>`
          select shop_checkout_invoice('checkout-test-first', ${JSON.stringify(checkout)}, null,
            current_date, ${tx.json(checkout)}) id
        `;
      });
      const replay = await post("checkout-test-first", checkout, other);
      expect(replay[0]?.id).toBe(winner[0]?.id);
      await expect(
        post("checkout-test-first", { ...checkout, received: 55 }, other),
      ).rejects.toThrow(/different sale/);
      const billId = winner[0]!.id;
      const [saved] = await sql`
        select b.status, l.amount::text net, p.amount::text paid, l.product_name,
          i.quantity::text on_hand
        from invoices b join invoice_lines l on l.invoice_id = b.id
        join payments p on p.invoice_id = b.id
        join inventory_items i on i.id = l.inventory_item_id
        where b.id = ${billId}
      `;
      expect(saved).toMatchObject({
        status: "partial",
        net: "90.00",
        paid: "60.00",
        product_name: "Test piece",
        on_hand: "0.000",
      });
      const [invoiceReport] = await sql`
        select "lineCount", "paymentModes", "recordedReturns"::text as returns, net::text as net
        from shop_invoice_report_details(current_date, current_date)
      `;
      expect(invoiceReport).toMatchObject({
        lineCount: 1,
        paymentModes: ["UPI"],
        returns: "0",
        net: "90.00",
      });
      const [listed] = await sql<{ result: { products: object[]; productTotal: number } }[]>`
        select shop_item_sales_report(current_date, current_date, 1, 1) as result
      `;
      expect(listed?.result.productTotal).toBe(1);
      expect(listed?.result.products).toMatchObject([
        { code: "CO-1", unit: "NO", quantity_sold: 1, net_sales: 90 },
      ]);
      await expect(
        post(
          "checkout-test-failed",
          {
            ...checkout,
            customer: { kind: "new", name: "Rollback buyer", phone: "", address: "" },
            lines: [item("IN9330001"), item("IN9330002")],
            discount: 0,
            total: 200,
            received: 200,
          },
          other,
        ),
      ).rejects.toThrow(/Stock changed for IN9330002/);
      const [rollback] = await sql`
        select quantity::text, status from inventory_items where inventory_no = 'IN9330001'
      `;
      expect(rollback).toEqual({ quantity: "1.000", status: "available" });
      expect(await sql`select id from customers where name = 'Rollback buyer'`).toHaveLength(0);
      expect(await sql`select id from payments where invoice_id = ${billId}`).toHaveLength(1);
      expect(
        await sql`select id from shop_audit where action = 'checkout' and record_id = ${billId}`,
      ).toHaveLength(1);

      const due = { ...checkout, lines: [item("IN9330003")], received: 0, paymentMode: "DUE" };
      const results = await Promise.allSettled([
        post("checkout-test-due-a", due),
        post("checkout-test-due-b", due, other),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const walkInBills = await sql`
        select b.status, b.customer_id from invoices b join customers c on c.id = b.customer_id
        where c.is_walk_in order by b.status
      `;
      expect(walkInBills.map(({ status }) => status)).toEqual(["open", "partial"]);
      expect(new Set(walkInBills.map(({ customer_id }) => customer_id)).size).toBe(1);
    } finally {
      await other.end();
    }
  });

  it("keeps full-period unit totals and groups recorded refunds by the payment date", async () => {
    const [parent] = await sql<{ id: string }[]>`
      insert into product_groups (name, code) values ('Report garments', 'RPT-PARENT') returning id
    `;
    const [category] = await sql<{ id: string }[]>`
      insert into product_groups (name, code, parent_id)
      values ('Report category', 'RPT-CHILD', ${parent!.id}) returning id
    `;
    const [buyer] = await sql<{ id: string }[]>`
      insert into customers (name) values ('History report buyer') returning id
    `;
    const [bill] = await sql<{ id: string }[]>`
      insert into invoices (bill_no, billed_on, status, customer_id)
      values ('RPT-PARITY', '2025-02-02', 'open', ${buyer!.id}) returning id
    `;
    await sql`
      with items as (
        insert into products (code, name, unit, price, group_id)
        values ('RPT-PCS', 'Report pieces', 'NO', 100, ${category!.id}),
          ('RPT-MT', 'Report fabric', 'MT', 100, ${category!.id})
        returning id, code, unit
      )
      insert into invoice_lines (invoice_id, product_id, inventory_no, quantity, rate, amount)
      select ${bill!.id}, id, code, case when unit = 'NO' then 2 else 1.5 end, 100,
        case when unit = 'NO' then 200 else 150 end
      from items
    `;
    await sql`
      insert into payments (invoice_id, paid_on, mode, amount) values
        (${bill!.id}, '2025-02-03', 'SALES RETURN', 30), (${bill!.id}, '2025-02-03', 'CASH', 10),
        (${bill!.id}, '2025-03-01', 'SALES RETURN', 20)
    `;
    const [report] = await sql<{ data: unknown }[]>`
      select shop_item_sales_report('2025-02-01', '2025-02-28', 1, 1) as data
    `;
    expect(report?.data).toMatchObject({
      productTotal: 2,
      products: [{ code: "RPT-PCS", category: "Report garments / Report category" }],
      unitTotals: [
        { unit: "MT", quantity_before_returns: 1.5, quantity_returned: 0, quantity_sold: 1.5 },
        { unit: "NO", quantity_before_returns: 2, quantity_returned: 0, quantity_sold: 2 },
      ],
    });
    const activity = (monthly: boolean) => sql`
      select period::text, sales::int, refunds::int
      from shop_sales_expense_activity('2025-02-01', '2025-03-31', ${monthly})
    `;
    expect(await activity(false)).toEqual([
      { period: "2025-02-02", sales: 350, refunds: 0 },
      { period: "2025-02-03", sales: 0, refunds: 30 },
      { period: "2025-03-01", sales: 0, refunds: 20 },
    ]);
    expect(await activity(true)).toEqual([
      { period: "2025-02-01", sales: 350, refunds: 30 },
      { period: "2025-03-01", sales: 0, refunds: 20 },
    ]);
  });

  it("edits one line price without moving stock and protects settled amounts", async () => {
    const [group] = await sql<{ id: string }[]>`insert into product_groups(code,name) values ('PRICEQA','Price test') returning id`;
    const [product] = await sql<{ id: string }[]>`
      insert into products(code,name,group_id,unit,price) values ('PRICEQA-1','Price piece',${group!.id},'NO',200) returning id`;
    const [stock] = await sql<{ id: string }[]>`
      insert into inventory_items(product_id,inventory_no,quantity,status) values (${product!.id},'IN9850031',0,'sold') returning id`;
    const [buyer] = await sql<{ id: string }[]>`insert into customers(name) values ('Price buyer') returning id`;
    const [bill] = await sql<{ id: string }[]>`insert into invoices(customer_id,status) values (${buyer!.id},'paid') returning id`;
    const [line] = await sql<{ id: string }[]>`
      insert into invoice_lines(invoice_id,inventory_item_id,product_id,inventory_no,quantity,rate,amount)
      values (${bill!.id},${stock!.id},${product!.id},'IN9850031',1,200,150) returning id`;
    await sql`insert into payments(invoice_id,amount,mode) values (${bill!.id},150,'CASH')`;
    const edit = (key: string, discount: number) => sql`
      select shop_edit_invoice_line_price(${key},${key},null,${bill!.id},${line!.id},1,200,150,220,${discount})`;
    await expect(edit("price-too-low", 80)).rejects.toThrow(/less than the amount already settled/);
    const saved = await edit("price-correct", 60);
    expect(await edit("price-correct", 60)).toEqual(saved);
    expect(await sql`select inventory_no,quantity::int,rate::int,amount::int from invoice_lines where id=${line!.id}`)
      .toEqual([{ inventory_no: "IN9850031", quantity: 1, rate: 220, amount: 160 }]);
    expect(await sql`select quantity::int,status from inventory_items where id=${stock!.id}`)
      .toEqual([{ quantity: 0, status: "sold" }]);
    expect(await sql`select id from invoice_item_returns where invoice_id=${bill!.id}`).toHaveLength(0);
  });

  it("replaces stock in one transaction and rolls back a replacement below collected payments", async () => {
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name) values ('SWAP', 'Replacement test') returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (name, code, group_id, unit, price)
      values ('Replacement piece', 'SWAP-1', ${group!.id}, 'NO', 120) returning id
    `;
    const [before, after] = await sql<{ id: string }[]>`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${product!.id}, 'IN9850021', 0, 'sold'), (${product!.id}, 'IN9850022', 1, 'available')
      returning id
    `;
    const [buyer] = await sql<
      { id: string }[]
    >`insert into customers(name) values ('Exchange buyer') returning id`;
    const [invoice] = await sql<{ id: string }[]>`
      insert into invoices(customer_id,billed_on,status) values (${buyer!.id},'2026-12-06','paid') returning id
    `;
    const [line] = await sql<{ id: string }[]>`
      insert into invoice_lines(invoice_id,inventory_item_id,product_id,inventory_no,quantity,rate,amount)
      values (${invoice!.id},${before!.id},${product!.id},'IN9850021',1,100,100) returning id
    `;
    await sql`insert into payments (invoice_id,amount,paid_on,mode) values (${invoice!.id},100,'2026-12-06','CASH')`;
    const swap = (key: string, amount: number) => sql<{ id: string }[]>`
      select shop_replace_invoice_item(
        ${key}, ${String(amount)}, null, ${invoice!.id}, ${buyer!.id}, ${line!.id}, 1, 100,
        ${sql.json({ stock_id: after!.id, product_id: product!.id, catalogue_rate: 120, quantity: 1, rate: 120, amount })}
      ) as id
    `;
    await expect(swap("cheap-exchange", 80)).rejects.toThrow(/below the amount already collected/);
    expect(await sql`select status from inventory_items where id = ${before!.id}`).toEqual([
      { status: "sold" },
    ]);
    expect(await sql`select status from inventory_items where id = ${after!.id}`).toEqual([
      { status: "available" },
    ]);
    expect(
      await sql`select inventory_no from invoice_lines where invoice_id = ${invoice!.id}`,
    ).toEqual([{ inventory_no: "IN9850021" }]);

    expect(
      await sql`select id from invoice_item_returns where invoice_id = ${invoice!.id}`,
    ).toHaveLength(0);
    const changed = await swap("safe-exchange", 120);
    expect(await swap("safe-exchange", 120)).toEqual(changed);
    expect(
      await sql`
      select inventory_no, returned_quantity::text, line_value_removed::text
      from invoice_item_returns where invoice_id = ${invoice!.id}
    `,
    ).toEqual([
      { inventory_no: "IN9850021", returned_quantity: "1.000", line_value_removed: "100.00" },
    ]);
    expect(
      await sql`select inventory_no, amount::int from invoice_lines where invoice_id = ${invoice!.id}`,
    ).toEqual([{ inventory_no: "IN9850022", amount: 120 }]);
    expect(await sql`select status from inventory_items where id = ${before!.id}`).toEqual([
      { status: "available" },
    ]);
    expect(await sql`select status from inventory_items where id = ${after!.id}`).toEqual([
      { status: "sold" },
    ]);
    expect(await sql`select status from invoices where id = ${invoice!.id}`).toEqual([
      { status: "partial" },
    ]);
  });

  it("adds one tailoring job to a paid invoice and preserves its discounts, payments and buyer", async () => {
    const [customer] = await sql<{ id: string }[]>`
      insert into customers (name) values ('Posted invoice buyer') returning id
    `;
    const [garment] = await sql<{ id: string }[]>`
      insert into stitching_products (name) values ('Posted invoice blouse') returning id
    `;
    const [invoice] = await sql<{ id: string }[]>`
      insert into invoices (customer_id, billed_on, status)
      values (${customer!.id}, '2026-12-01', 'paid') returning id
    `;
    await sql`
      insert into invoice_lines (invoice_id, product_id, inventory_no, quantity, rate, amount)
      values (${invoice!.id}, '88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1', 'PAIDJOB01', 1, 70, 60)
    `;
    await sql`
      insert into payments (invoice_id, amount, paid_on, mode)
      values (${invoice!.id}, 60, '2026-12-01', 'UPI')
    `;
    const order = {
      stitching_product_id: garment!.id,
      amount: 25,
      delivery_on: "2026-12-18",
      wearer: "Family member",
    };
    const save = (key: string, buyer = customer!.id) => sql<{ id: string }[]>`
      select shop_add_invoice_tailoring_job(
        ${key}, 'same-posted-tailoring-payload', null, ${invoice!.id}, ${buyer}, '2026-12-06',
        ${sql.json(order)}, '[{"label":"WAIST","value":"30"}]'
      ) as id
    `;
    await expect(save("posted-wrong-customer", garment!.id)).rejects.toThrow(/customer changed/);
    const [job] = await save("posted-tailoring-retry");
    expect(await save("posted-tailoring-retry")).toEqual([job]);
    const [saved] = await sql`
      select
        (select status from invoices where id = ${invoice!.id}) as status,
        (select sum(amount)::int from invoice_lines where invoice_id = ${invoice!.id}) as net,
        (select sum(amount)::int from payments where invoice_id = ${invoice!.id}) as collected,
        (select (rate - amount)::int from invoice_lines where invoice_id = ${invoice!.id}
          and inventory_no = 'PAIDJOB01') as original_discount,
        (select count(*)::int from invoice_lines where invoice_id = ${invoice!.id}
          and stitching_order_id = ${job!.id}) as links,
        (select value from stitching_order_measurements where order_id = ${job!.id}) as measurement,
        (select customer_id from stitching_orders where id = ${job!.id}) as customer_id
    `;
    expect(saved).toEqual({
      status: "partial",
      net: 85,
      collected: 60,
      original_discount: 10,
      links: 1,
      measurement: "30",
      customer_id: customer!.id,
    });
  });

  it("creates invoice tailoring and measurements atomically, including retries and stock rollback", async () => {
    const [garment] = await sql<{ id: string }[]>`
      insert into stitching_products(name) values ('Checkout tailoring garment') returning id
    `;
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name) values ('COJOB', 'Checkout job fabric') returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (code, name, group_id, unit, price)
      values ('COJOB-1', 'Checkout job piece', ${group!.id}, 'NO', 100) returning id
    `;
    await sql`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${product!.id}, 'IN9330051', 1, 'available')
    `;
    const checkout = {
      customer: { kind: "new", name: "Checkout job customer", phone: "", address: "" },
      lines: [],
      discount: 0,
      total: 250,
      received: 250,
      paymentMode: "UPI",
      newTailoring: [
        {
          order: {
            stitching_product_id: garment!.id,
            amount: 250,
            delivery_on: "2026-12-18",
            wearer: "Family member",
            garment_category: "Women",
            design_details: "Contrast piping",
            garment_size: "M",
            tailoring_notes: "Confirm fitting",
          },
          measurements: [{ label: "WAIST", value: "30" }],
        },
      ],
    };
    const run = (key: string, data: Parameters<typeof sql.json>[0]) => sql<{ id: string }[]>`
      select shop_checkout_invoice_with_tailoring(
        ${key}, ${JSON.stringify(data)}, null, '2026-12-06', ${sql.json(data)}
      ) as id
    `;
    await expect(
      run("new-tailoring-rollback", {
        ...checkout,
        customer: { ...checkout.customer, name: "Rolled back job customer" },
        lines: [{ inventoryNo: "IN9330051", productId: product!.id, quantity: 1, rate: 100 }],
        total: 349,
      }),
    ).rejects.toThrow(/invoice total changed/);
    const [afterFailure] = await sql`
      select
        (select count(*)::int from customers where name = 'Rolled back job customer') as customers,
        (select count(*)::int from stitching_orders where stitching_product_id = ${garment!.id}) as jobs,
        (select quantity::int from inventory_items where inventory_no = 'IN9330051') as stock
    `;
    expect(afterFailure).toEqual({ customers: 0, jobs: 0, stock: 1 });

    const [posted] = await run("new-tailoring-mixed", {
      ...checkout,
      lines: [{ inventoryNo: "IN9330051", productId: product!.id, quantity: 1, rate: 100 }],
      total: 350,
    });
    expect(
      await run("new-tailoring-mixed", {
        ...checkout,
        lines: [{ inventoryNo: "IN9330051", productId: product!.id, quantity: 1, rate: 100 }],
        total: 350,
      }),
    ).toEqual([posted]);
    const jobs = await sql`
      select c.name, o.wearer, o.status, l.amount::int as amount, m.value,
        o.customer_id = i.customer_id as same_customer
      from stitching_orders o
      join customers c on c.id = o.customer_id
      join invoice_lines l on l.stitching_order_id = o.id
      join invoices i on i.id = l.invoice_id
      join stitching_order_measurements m on m.order_id = o.id
      where i.id = ${posted!.id}
    `;
    expect(jobs).toEqual([
      {
        name: "Checkout job customer",
        wearer: "Family member",
        status: "PENDING",
        amount: 250,
        value: "30",
        same_customer: true,
      },
    ]);

    const [free] = await run("free-tailoring-job", {
      ...checkout,
      customer: { kind: "walk-in" },
      total: 0,
      received: 0,
      newTailoring: checkout.newTailoring.map((job) => ({
        ...job,
        order: { ...job.order, amount: 0 },
      })),
    });
    const freeJobs = await sql`
      select c.is_walk_in, l.amount::int as amount
      from invoice_lines l
      join stitching_orders o on l.stitching_order_id = o.id
      join customers c on c.id = o.customer_id
      where l.invoice_id = ${free!.id}
    `;
    expect(freeJobs).toEqual([{ is_walk_in: true, amount: 0 }]);
  });

  it("links a tailoring-only or mixed invoice once and preserves earlier measurement snapshots", async () => {
    const [buyer] = await sql<
      { id: string }[]
    >`insert into customers(name) values ('Tailoring buyer') returning id`;
    const [different] = await sql<
      { id: string }[]
    >`insert into customers(name) values ('Other tailoring buyer') returning id`;
    const [garment] = await sql<
      { id: string }[]
    >`insert into stitching_products(name) values ('Test garment') returning id`;
    const tailor = "d3fe7ad3-238e-4521-a944-71235c65ff36";
    await sql`insert into auth.users(id,email,raw_user_meta_data) values (${tailor}, 'tailor@example.test', '{}')`;
    await sql`
      insert into employees(id, full_name, email, department) values (${tailor}, 'Test Tailor', 'tailor@example.test', 'TAILORING')
      on conflict (id) do update set department = excluded.department
    `;
    const [savedOrder] = await sql<{ order_id: string }[]>`
      select shop_save_stitching_assignment(null,
        ${sql.json({
          customer_id: buyer!.id,
          stitching_product_id: garment!.id,
          ordered_on: "2026-12-06",
          status: "PENDING",
          amount: 300,
          tailor_id: tailor,
        })},
        '[{"label":"Waist","value":"34+2"}]') order_id
    `;
    const orderId = savedOrder!.order_id;
    const [older] = await sql<{ id: string }[]>`
      insert into stitching_orders(customer_id,stitching_product_id,status,amount,checkout_billable)
      values (${buyer!.id},${garment!.id},'PENDING',300,false) returning id
    `;
    const [card] = await sql<{ id: string }[]>`
      insert into customer_measurement_profiles(customer_id,product_id,person_name,measurements)
      values (${buyer!.id},${garment!.id},'Family member','[{"label":"Waist","value":"34+2"}]') returning id
    `;
    await sql`update customer_measurement_profiles set measurements = '[{"label":"Waist","value":"36"}]' where id = ${card!.id}`;
    expect(
      await sql`select value from stitching_order_measurements where order_id = ${orderId}`,
    ).toEqual([{ value: "34+2" }]);

    const quote = {
      customer: { kind: "existing", id: buyer!.id },
      lines: [],
      tailoring: [{ orderId, rate: 300 }],
      discount: 0,
      total: 300,
      received: 0,
      paymentMode: "DUE",
    };
    const run = (
      key: string,
      data: Omit<typeof quote, "lines"> & {
        lines: { inventoryNo: string; productId: string; quantity: number; rate: number }[];
      },
    ) => sql<{ id: string }[]>`
      select shop_checkout_invoice(${key}, ${JSON.stringify(data)}, null, current_date, ${sql.json(data)}) id
    `;
    expect(await sql`select id from shop_billable_stitching(${buyer!.id}, '')`).toEqual([
      { id: orderId },
    ]);
    await expect(
      run("tailoring-wrong-customer", {
        ...quote,
        customer: { kind: "existing", id: different!.id },
      }),
    ).rejects.toThrow(/selected customer/);
    await expect(
      run("tailoring-legacy-order", { ...quote, tailoring: [{ orderId: older!.id, rate: 300 }] }),
    ).rejects.toThrow(/selected customer/);

    const posted = await run("tailoring-only", quote);
    expect(await run("tailoring-only", quote)).toEqual(posted);
    await expect(run("tailoring-duplicate", quote)).rejects.toThrow(/already billed/);
    expect(await sql`select id from shop_billable_stitching(${buyer!.id}, '')`).toHaveLength(0);
    expect(
      await sql`select quantity::text, inventory_item_id, stitching_order_id from invoice_lines where invoice_id = ${posted[0]!.id}`,
    ).toEqual([{ quantity: "1.000", inventory_item_id: null, stitching_order_id: orderId }]);
    await expect(sql`update stitching_orders set amount=350 where id = ${orderId}`).rejects.toThrow(
      /order is billed/,
    );
    await expect(
      sql`update invoices set customer_id = ${different!.id} where id = ${posted[0]!.id}`,
    ).rejects.toThrow(/current customer/);
    const [billing] = await sql`select shop_stitching_billing(${orderId}) as result`;
    expect(billing?.["result"]).toMatchObject({
      bill: { id: posted[0]!.id, amount: 300 },
      tailorId: tailor,
    });
    expect(await sql`select shop_cancel_invoice(${posted[0]!.id}, 'Test cancellation') ok`).toEqual(
      [{ ok: "ok" }],
    );

    const [group] = await sql<{ id: string }[]>`
      insert into product_groups(code,name) values ('MIX','Test mixed invoice') returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products(code,name,group_id,unit,price) values ('MIX-01','Test fabric',${group!.id},'MT',100) returning id
    `;
    await sql`insert into inventory_items(product_id,inventory_no,quantity,status) values(${product!.id},'IN9330044',4,'available')`;
    const [mixed] = await run("tailoring-mixed", {
      ...quote,
      lines: [{ inventoryNo: "IN9330044", productId: product!.id, quantity: 2, rate: 100 }],
      total: 500,
      received: 500,
      paymentMode: "CASH",
    });
    expect(await sql`select status from invoices where id = ${mixed!.id}`).toEqual([
      { status: "paid" },
    ]);
    expect(
      await sql`select quantity::text from inventory_items where inventory_no='IN9330044'`,
    ).toEqual([{ quantity: "2.000" }]);
    expect(await sql`select amount::text from payments where invoice_id=${mixed!.id}`).toEqual([
      { amount: "500.00" },
    ]);
  });

  it("keeps one sale, one payment, and one return when the same operation repeats", async () => {
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name, discount_percent)
      values ('T1', 'Test', 0) returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (code, name, group_id, unit, price)
      values ('TF-1', 'Test fabric', ${group!.id}, 'MT', 100) returning id
    `;
    const [customer] = await sql<{ id: string }[]>`
      insert into customers (name) values ('Test') returning id
    `;
    const [stock] = await sql<{ id: string }[]>`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${product!.id}, 'IN9000001', 10, 'available') returning id
    `;
    const [bill] = await sql<{ id: string }[]>`
      insert into invoices (customer_id, bill_no, status, billed_on)
      values (${customer!.id}, '9000001', 'draft', current_date) returning id
    `;
    const key = "op-fabric-0001";
    const hash = "hash-one";
    const first = await sql<{ shop_add_invoice_line_once: string }[]>`
      select shop_add_invoice_line_once(
        ${key}, ${hash}, null, ${bill!.id}, ${customer!.id}, ${stock!.id}, ${product!.id},
        'IN9000001', 10, 2, 100, 200, false
      )
    `;
    const second = await sql<{ shop_add_invoice_line_once: string }[]>`
      select shop_add_invoice_line_once(
        ${key}, ${hash}, null, ${bill!.id}, ${customer!.id}, ${stock!.id}, ${product!.id},
        'IN9000001', 8, 2, 100, 200, false
      )
    `;
    expect(second[0]?.shop_add_invoice_line_once).toBe(first[0]?.shop_add_invoice_line_once);
    const [left] = await sql<{ quantity: string }[]>`
      select quantity::text from inventory_items where id = ${stock!.id}
    `;
    expect(Number(left?.quantity)).toBe(8);
    await expect(
      sql`select shop_add_invoice_line_once(
        ${key}, 'other-hash', null, ${bill!.id}, ${customer!.id}, ${stock!.id}, ${product!.id},
        'IN9000001', 8, 1, 100, 100, false
      )`,
    ).rejects.toThrow(/different sale/);

    const genuine = await sql`
      select shop_add_invoice_line_once(
        'op-fabric-0002', 'hash-two', null, ${bill!.id}, ${customer!.id}, ${stock!.id}, ${product!.id},
        'IN9000001', 8, 1, 100, 100, false
      )
    `;
    expect(genuine).toHaveLength(1);
    const [afterSecondCut] = await sql<{ quantity: string }[]>`
      select quantity::text from inventory_items where id = ${stock!.id}
    `;
    expect(Number(afterSecondCut?.quantity)).toBe(7);

    const pay = await sql<{ shop_collect_invoice_once: string }[]>`
      select shop_collect_invoice_once(
        'op-pay-0001', 'pay-hash', null, ${bill!.id}, 50, current_date, 'CASH', null
      )
    `;
    const payAgain = await sql<{ shop_collect_invoice_once: string }[]>`
      select shop_collect_invoice_once(
        'op-pay-0001', 'pay-hash', null, ${bill!.id}, 50, current_date, 'CASH', null
      )
    `;
    expect(pay[0]?.shop_collect_invoice_once).toBe("ok");
    expect(payAgain[0]?.shop_collect_invoice_once).toBe("ok");
    const [payments] = await sql<{ count: string }[]>`
      select count(*)::text from payments where invoice_id = ${bill!.id}
    `;
    expect(payments?.count).toBe("1");

    const lineId = first[0]?.shop_add_invoice_line_once;
    if (!lineId) throw new Error("The sale did not return a line.");
    const partialReturn = () => sql`select shop_return_invoice_line_once(
      'op-return-0001', 'return-hash', null, ${bill!.id}, ${lineId}::uuid, 2, 200, 1.25, 125
    )`;
    await partialReturn();
    await partialReturn();
    expect(
      await sql`
      select unit, returned_quantity::text, line_value_removed::text from invoice_item_returns
      where invoice_id = ${bill!.id} and returned_on = (now() at time zone 'Asia/Kolkata')::date
    `,
    ).toEqual([{ unit: "MT", returned_quantity: "0.750", line_value_removed: "75.00" }]);
    await sql`select shop_return_invoice_line_once(
      'op-return-0002', 'return-rest', null, ${bill!.id}, ${lineId}::uuid, 1.25, 125, 0, 0
    )`;
    const [restored] = await sql<{ quantity: string }[]>`
      select quantity::text from inventory_items where id = ${stock!.id}
    `;
    expect(Number(restored?.quantity)).toBe(9);
    expect(await sql`select id from invoice_lines where id = ${lineId}::uuid`).toHaveLength(0);
    expect(
      await sql`
      select bill_no, inventory_no, returned_quantity::text from invoice_item_returns
      where invoice_id = ${bill!.id} order by returned_quantity
    `,
    ).toEqual([
      { bill_no: "9000001", inventory_no: "IN9000001", returned_quantity: "0.750" },
      { bill_no: "9000001", inventory_no: "IN9000001", returned_quantity: "1.250" },
    ]);
    await sql`update invoice_item_returns r set returned_on = i.billed_on + 1
      from invoices i where i.id = r.invoice_id and i.id = ${bill!.id}`;
    const [reported] = await sql<{ row: Record<string, unknown> }[]>`
      select row from invoices i,
        jsonb_array_elements(shop_item_sales_report(i.billed_on, i.billed_on, 1, 100) -> 'products') row
      where i.id = ${bill!.id} and row ->> 'code' = (
        select code from products where id = ${product!.id}
      )
    `;
    expect(reported?.row).toMatchObject({
      unit: "MT",
      quantity_before_returns: 3,
      quantity_returned: 2,
      quantity_sold: 1,
      net_sales: 100,
    });
  });

  async function seedPiece(code: string, inventoryNo: string) {
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name) values (${code}, ${code}) returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (code, name, group_id, unit, price)
      values (${code}, ${code}, ${group!.id}, 'NO', 40) returning id
    `;
    const [customer] = await sql<{ id: string }[]>`
      insert into customers (name) values (${code}) returning id
    `;
    const [stock] = await sql<{ id: string }[]>`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${product!.id}, ${inventoryNo}, 1, 'available') returning id
    `;
    const [bill] = await sql<{ id: string }[]>`
      insert into invoices (customer_id, bill_no, status, billed_on)
      values (${customer!.id}, ${inventoryNo}, 'open', current_date) returning id
    `;
    return { product: product!.id, customer: customer!.id, stock: stock!.id, bill: bill!.id };
  }

  it("lets only one of two simultaneous sales take the last piece", async () => {
    const row = await seedPiece("PC1", "IN9000101");
    const a = postgres(url, { max: 1 });
    const b = postgres(url, { max: 1 });
    const sell = (db: postgres.Sql) =>
      db`select shop_add_invoice_line(
        ${row.bill}, ${row.customer}, ${row.stock}, ${row.product},
        'IN9000101', 1, 1, 40, 40, true
      )`;
    const results = await Promise.allSettled([sell(a), sell(b)]);
    await a.end();
    await b.end();
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const [left] = await sql<{ quantity: string; lines: string }[]>`
      select i.quantity::text, (select count(*)::text from invoice_lines where invoice_id = ${row.bill}) as lines
      from inventory_items i where i.id = ${row.stock}
    `;
    expect(Number(left?.quantity)).toBe(0);
    expect(left?.lines).toBe("1");
  });

  it("lets only one of two simultaneous fabric cuts use the same stock reading", async () => {
    const [group] = await sql<{ id: string }[]>`
      insert into product_groups (code, name) values ('FBX', 'FBX') returning id
    `;
    const [product] = await sql<{ id: string }[]>`
      insert into products (code, name, group_id, unit, price)
      values ('FBX', 'FBX', ${group!.id}, 'MT', 10) returning id
    `;
    const [customer] = await sql<
      { id: string }[]
    >`insert into customers (name) values ('FBX') returning id`;
    const [stock] = await sql<{ id: string }[]>`
      insert into inventory_items (product_id, inventory_no, quantity, status)
      values (${product!.id}, 'IN9000102', 5, 'available') returning id
    `;
    const [bill] = await sql<{ id: string }[]>`
      insert into invoices (customer_id, bill_no, status, billed_on)
      values (${customer!.id}, 'IN9000102', 'open', current_date) returning id
    `;
    const a = postgres(url, { max: 1 });
    const b = postgres(url, { max: 1 });
    const cut = (db: postgres.Sql) =>
      db`select shop_add_invoice_line(
        ${bill!.id}, ${customer!.id}, ${stock!.id}, ${product!.id},
        'IN9000102', 5, 3, 10, 30, false
      )`;
    const results = await Promise.allSettled([cut(a), cut(b)]);
    await a.end();
    await b.end();
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const [left] = await sql<{ quantity: string }[]>`
      select quantity::text from inventory_items where id = ${stock!.id}
    `;
    expect(Number(left?.quantity)).toBe(2);
  });

  it("restores stock once when a return is repeated at the same time", async () => {
    const row = await seedPiece("RT1", "IN9000103");
    const [line] = await sql<{ id: string }[]>`
      select shop_add_invoice_line(
        ${row.bill}, ${row.customer}, ${row.stock}, ${row.product},
        'IN9000103', 1, 1, 40, 40, true
      ) as id
    `;
    const a = postgres(url, { max: 1 });
    const b = postgres(url, { max: 1 });
    const back = (db: postgres.Sql) =>
      db`select shop_return_invoice_line_once(
        'return-race-0103', 'same-hash', null, ${row.bill}, ${line!.id}::uuid, 1, 40, 0, 0
      )`;
    const results = await Promise.allSettled([back(a), back(b)]);
    await a.end();
    await b.end();
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    const [left] = await sql<{ quantity: string }[]>`
      select quantity::text from inventory_items where id = ${row.stock}
    `;
    expect(Number(left?.quantity)).toBe(1);
    const [reported] = await sql<{ row: Record<string, unknown> }[]>`
      select row from invoices i,
        jsonb_array_elements(shop_item_sales_report(i.billed_on, i.billed_on, 1, 100) -> 'products') row
      where i.id = ${row.bill} and row ->> 'code' = 'RT1'
    `;
    expect(reported?.row).toMatchObject({
      unit: "NO",
      quantity_before_returns: 1,
      quantity_returned: 1,
      quantity_sold: 0,
      net_sales: 0,
    });
  });

  it("keeps a partial balance and refuses a second collection past it", async () => {
    const row = await seedPiece("PAY1", "IN9000104");
    await sql`select shop_add_invoice_line(
      ${row.bill}, ${row.customer}, ${row.stock}, ${row.product},
      'IN9000104', 1, 1, 40, 40, true
    )`;
    const first = await sql<{ shop_collect_invoice_once: string }[]>`
      select shop_collect_invoice_once(
        'pay-0104-a', 'a', null, ${row.bill}, 15, current_date, 'UPI', null
      )
    `;
    expect(first[0]?.shop_collect_invoice_once).toBe("ok");
    const second = await sql<{ shop_collect_invoice_once: string }[]>`
      select shop_collect_invoice_once(
        'pay-0104-b', 'b', null, ${row.bill}, 30, current_date, 'CASH', null
      )
    `;
    expect(second[0]?.shop_collect_invoice_once).toBe("exceeds_balance");
    const [money] = await sql<{ paid: string }[]>`
      select coalesce(sum(amount), 0)::text as paid from payments where invoice_id = ${row.bill}
    `;
    expect(Number(money?.paid)).toBe(15);
  });

  it("cancels an unpaid bill once and restores the piece", async () => {
    const row = await seedPiece("CAN1", "IN9000105");
    await sql`select shop_add_invoice_line(
      ${row.bill}, ${row.customer}, ${row.stock}, ${row.product},
      'IN9000105', 1, 1, 40, 40, true
    )`;
    const outcome = await sql<{ shop_cancel_invoice: string }[]>`
      select shop_cancel_invoice(${row.bill}, 'customer changed their mind')
    `;
    expect(outcome[0]?.shop_cancel_invoice).toBe("ok");
    const again = await sql<{ shop_cancel_invoice: string }[]>`
      select shop_cancel_invoice(${row.bill}, 'customer changed their mind')
    `;
    expect(again[0]?.shop_cancel_invoice).toBe("cancelled");
    const [left] = await sql<{ quantity: string; status: string }[]>`
      select quantity::text, status from inventory_items where id = ${row.stock}
    `;
    expect(Number(left?.quantity)).toBe(1);
    expect(left?.status).toBe("available");
  });

  it("rolls back a failed sale so stock and lines stay together", async () => {
    const row = await seedPiece("RB1", "IN9000106");
    await expect(
      sql.begin(async (tx) => {
        await tx`update inventory_items set quantity = 0, status = 'sold' where id = ${row.stock}`;
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    const [left] = await sql<{ quantity: string; lines: string }[]>`
      select quantity::text, (select count(*)::text from invoice_lines where invoice_id = ${row.bill}) as lines
      from inventory_items where id = ${row.stock}
    `;
    expect(Number(left?.quantity)).toBe(1);
    expect(left?.lines).toBe("0");
  });

  it("keeps the printed product name after a rename and blocks deletion", async () => {
    const row = await seedPiece("NM1", "IN9000107");
    await sql`select shop_add_invoice_line(
      ${row.bill}, ${row.customer}, ${row.stock}, ${row.product},
      'IN9000107', 1, 1, 40, 40, true
    )`;
    await sql`update products set name = 'Renamed blouse', code = 'NM1B' where id = ${row.product}`;
    const [line] = await sql<{ product_name: string; product_code: string }[]>`
      select product_name, product_code from invoice_lines where invoice_id = ${row.bill}
    `;
    expect(line?.product_name).toBe("NM1");
    expect(line?.product_code).toBe("NM1");
    await expect(sql`delete from products where id = ${row.product}`).rejects.toThrow(
      /restrict|foreign key/i,
    );
  });

  it("does not let a stock count erase a sale that is already changing quantity", async () => {
    const row = await seedPiece("ST1", "IN9000108");
    const seller = postgres(url, { max: 1 });
    const counter = postgres(url, { max: 1 });
    await seller`begin`;
    await seller`update inventory_items set quantity = 0, status = 'sold' where id = ${row.stock}`;
    await counter`set lock_timeout = '300ms'`;
    await expect(
      counter`select start_stock_count('00000000-0000-4000-8000-000000000001'::uuid, null)`,
    ).rejects.toThrow(/lock|timeout/i);
    await seller`commit`;
    await seller.end();
    await counter.end();
    const [left] = await sql<{ quantity: string }[]>`
      select quantity::text from inventory_items where id = ${row.stock}
    `;
    expect(Number(left?.quantity)).toBe(0);
  });

  it("refuses a shop function and an audit change from a signed-in shop role", async () => {
    const row = await seedPiece("AU1", "IN9000109");
    const limited = postgres(url, { max: 1 });
    await limited`set role authenticated`;
    await expect(
      limited`select public.shop_add_invoice_line_once(
        'blocked-key'::text, 'blocked-hash'::text, null::uuid,
        ${row.bill}::uuid, ${row.customer}::uuid, ${row.stock}::uuid, ${row.product}::uuid,
        'IN9000109'::text, 1::numeric, 1::numeric, 40::numeric, 40::numeric, true
      )`,
    ).rejects.toThrow(/permission denied/i);
    await limited.end();
    await sql`insert into shop_audit (action, record_table, detail) values ('sale_line', 'invoices', '{}'::jsonb)`;
    await expect(sql`update shop_audit set action = 'changed'`).rejects.toThrow(
      /cannot be changed/i,
    );
    await expect(sql`delete from shop_audit`).rejects.toThrow(/cannot be changed/i);
  });

  it("blocks and restores team access while preserving role and attendance history", async () => {
    const admin = "d75b62a6-6f20-4414-9e25-ea6d27142355";
    const staff = "f0b74eb5-cb17-43b0-9c13-7d1b938d8f53";
    await sql`insert into auth.users (id, email, raw_user_meta_data)
      values (${admin}, 'admin-team@example.test', '{}'), (${staff}, 'staff-team@example.test', '{}')`;
    await sql`insert into employees (id, full_name, email, department)
      values (${admin}, 'Team Admin', 'admin-team@example.test', 'SALES'),
        (${staff}, 'Team Staff', 'staff-team@example.test', 'TAILORING')`;
    await sql`insert into user_roles (user_id, role) values (${admin}, 'admin'), (${staff}, 'staff')
      on conflict do nothing`;
    await sql`insert into staff_attendance (employee_id, work_date, status, updated_by)
      values (${staff}, current_date, 'present', ${admin})`;
    const update = (
      actor: string,
      member: string,
      nextRole: string | null,
      action: string | null,
    ) => sql`select shop_update_team_access(${actor}, ${member}, ${nextRole}, ${action})`;
    const access = () => sql`select has_role(${staff}, 'staff') as active`;
    await expect(update(staff, admin, null, "block")).rejects.toMatchObject({ code: "PT409" });
    await expect(update(admin, admin, null, "block")).rejects.toMatchObject({ code: "PT409" });
    await update(admin, staff, null, "block");
    await update(admin, staff, "staff", null);
    expect(await access()).toEqual([{ active: false }]);
    await update(admin, staff, null, "allow");
    expect(await access()).toEqual([{ active: true }]);
    await update(admin, staff, null, "archive");
    expect(await access()).toEqual([{ active: false }]);
    expect(
      await sql`select e.archived_at is not null as archived, a.status
      from employees e join staff_attendance a on a.employee_id = e.id where e.id = ${staff}`,
    ).toEqual([{ archived: true, status: "present" }]);
    await expect(update(admin, staff, null, "allow")).rejects.toMatchObject({ code: "PT409" });
    expect(
      await sql`select has_function_privilege('authenticated',
      'shop_update_team_access(uuid,uuid,app_role,text)', 'execute') as allowed`,
    ).toEqual([{ allowed: false }]);
  });

  it("keeps imported measurements out of the live queue and saves new tailoring details atomically", async () => {
    const [record] = await sql<{ id: string; customer_id: string; customer_record: boolean }[]>`
      select id, customer_id, customer_record from stitching_orders where order_no = 'IMPORTED-REFERENCE'
    `;
    expect(record?.customer_record).toBe(true);
    expect(
      await sql`select value from stitching_order_measurements where order_id = ${record!.id}`,
    ).toEqual([{ value: "34+2" }]);
    await expect(
      sql`update stitching_orders set status = 'READY' where id = ${record!.id}`,
    ).rejects.toMatchObject({ code: "PT409" });
    await expect(sql`delete from stitching_orders where id = ${record!.id}`).rejects.toMatchObject({
      code: "PT409",
    });
    const [product] = await sql<{ id: string }[]>`
      insert into stitching_products (name) values ('Tailoring workflow test garment') returning id
    `;
    const order = {
      customer_id: record!.customer_id,
      stitching_product_id: product!.id,
      ordered_on: "2026-10-22",
      delivery_on: "2026-10-31",
      status: "PENDING",
      amount: 220,
      wearer: "Family member",
      garment_category: "Women",
      design_details: "Fitting sample",
      garment_size: "M",
      tailoring_notes: "Confirm fitting",
      other_measurements: "Side zip",
    };
    const [fresh] = await sql<{ id: string }[]>`
      select shop_save_tailoring_order(null, ${sql.json(order)}, '[{"label":"WAIST","value":"30"}]') as id
    `;
    expect(
      await sql`
      select customer_record, wearer, garment_category, design_details, garment_size, tailoring_notes, other_measurements
      from stitching_orders where id = ${fresh!.id}
    `,
    ).toEqual([
      {
        customer_record: false,
        wearer: order.wearer,
        garment_category: order.garment_category,
        design_details: order.design_details,
        garment_size: order.garment_size,
        tailoring_notes: order.tailoring_notes,
        other_measurements: order.other_measurements,
      },
    ]);
    const [board] = await sql<{ order_ids: string[] }[]>`
      select array(select e ->> 'id' from jsonb_array_elements(shop_stitching_board('2026-11-01')->'overdue'->'orders') e) as order_ids
    `;
    expect(board?.order_ids).toContain(fresh!.id);
    expect(board?.order_ids).not.toContain(record!.id);
    const [report] = await sql<
      {
        result: {
          rows: { id: string }[];
          summary: { received: number; overdue: number; customerRecords: number };
        };
      }[]
    >`
      select shop_tailoring_analytics('2026-10-01', '2026-11-01', '2026-11-01', 1, 25, '') as result
    `;
    expect(report?.result.summary.received).toBe(1);
    expect(report?.result.summary.overdue).toBe(1);
    expect(report?.result.summary.customerRecords).toBe(1);
    expect(report?.result.rows.map(({ id }) => id)).toEqual([fresh!.id]);

    await expect(sql`
      select shop_save_tailoring_order(${fresh!.id}, ${sql.json({ ...order, garment_category: "invalid" })},
        '[{"label":"WAIST","value":"99"}]')
    `).rejects.toMatchObject({ code: "23514" });
    expect(
      await sql`select value from stitching_order_measurements where order_id = ${fresh!.id}`,
    ).toEqual([{ value: "30" }]);
  });

  it("removes a standalone expense and preserves a row that also records a sale", async () => {
    const [simple, mixed] = await sql<{ id: string; category: string | null }[]>`
      insert into expense_records (sheet, entry_date, details, category, payee)
      values ('ledger', '2026-11-01', '{"cells":["Tea","","120"]}', 'Refreshments', 'Test supplier'),
        ('ledger', '2026-11-01', '{"cells":["Materials","","500","","TEST-SALE-1"]}', null, null)
      returning id, category
    `;
    expect(simple?.category).toBe("Refreshments");
    expect(await sql`select shop_delete_expense_only(${mixed!.id}) as removed`).toEqual([
      { removed: false },
    ]);
    expect(
      await sql`select details -> 'cells' ->> 4 as bill from expense_records where id = ${mixed!.id}`,
    ).toEqual([{ bill: "TEST-SALE-1" }]);
    expect(await sql`select shop_delete_expense_only(${simple!.id}) as removed`).toEqual([
      { removed: true },
    ]);
  });
  it("receives stock once and safely sells an explicitly shared barcode in parts", async () => {
    const [group] = await sql<
      { id: string }[]
    >`insert into product_groups(code,name) values ('QLT','Shared lot test') returning id`;
    const [product] = await sql<{ id: string }[]>`
      insert into products(code,name,group_id,unit,price) values ('QLT-1','Lot',${group!.id},'NO',10) returning id
    `;
    const receive = (qty: number) => sql<{ id: string }[]>`
      select id from shop_receive_stock_once('qa-stock-retry',null,${product!.id},null,${qty},1,null,null,null)
    `;
    const first = await receive(2);
    expect(first).toHaveLength(2);
    expect((await receive(2)).map((r) => r.id).sort()).toEqual(first.map((r) => r.id).sort());
    await expect(receive(3)).rejects.toMatchObject({ code: "PT409" });
    const [stock] = await sql<{ id: string }[]>`
      insert into inventory_items(product_id,inventory_no,quantity,received_quantity,status)
      values (${product!.id},'IN0017567',30,30,'available') returning id
    `;
    const [customer] = await sql<
      { id: string }[]
    >`insert into customers(name) values ('QA buyer') returning id`;
    const [bill] = await sql<
      { id: string }[]
    >`insert into invoices(customer_id,billed_on,status) values (${customer!.id},current_date,'draft') returning id`;
    const sell = (expected: number) =>
      sql`select shop_add_invoice_line(${bill!.id},${customer!.id},${stock!.id},${product!.id},'IN0017567',${expected},1,10,10,true)`;
    await sell(30);
    await sell(29);
    await expect(sell(30)).rejects.toMatchObject({ code: "PT409" });
    const [remaining] = await sql`select quantity from inventory_items where id = ${stock!.id}`;
    expect(Number(remaining?.["quantity"])).toBe(28);
    await expect(sql`select shop_adjust_stock(${stock!.id},28,31,null,null)`).rejects.toMatchObject(
      { code: "PT409" },
    );
  });
});
