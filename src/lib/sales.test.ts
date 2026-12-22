import { describe, expect, it } from "vitest";
import {
  applyGroupDiscount,
  billBook,
  billStatusLabel,
  billSettlement,
  paymentTotals,
  collectionProblem,
  lineAmount,
  nextBillNo,
  paymentStatus,
  priceLine,
  returnQuantity,
  selectBills,
  type InvoiceSummary,
} from "./sales";

describe("nextBillNo", () => {
  it("starts at 1 for an empty shop", () => {
    expect(nextBillNo([])).toBe("1");
  });

  it("continues after the highest numeric bill", () => {
    expect(nextBillNo(["26270977", "12", "BILL-A"])).toBe("26270978");
  });
});

describe("lineAmount", () => {
  it("rounds the line to paise", () => {
    expect(lineAmount(1.5, 99.99)).toBe(149.99);
  });
});

describe("applyGroupDiscount", () => {
  it("takes the group percent off the line", () => {
    expect(applyGroupDiscount(1, 1000, 10)).toEqual({ gross: 1000, discount: 100, amount: 900 });
  });

  it("leaves a line alone when the group has no discount", () => {
    expect(applyGroupDiscount(2, 50, 0)).toEqual({ gross: 100, discount: 0, amount: 100 });
  });
});

function bill(patch: Partial<InvoiceSummary>): InvoiceSummary {
  return {
    id: patch.id ?? "1",
    billNo: patch.billNo ?? "1",
    customerId: "c",
    customerName: patch.customerName ?? "A",
    billedOn: patch.billedOn ?? "2026-01-01",
    status: patch.status ?? "open",
    remarks: null,
    gross: patch.gross ?? 100,
    discount: patch.discount ?? 0,
    total: patch.total ?? 100,
    returnCredit: 0,
    refundDue: 0,
    collected: patch.collected ?? 0,
    balance: patch.balance ?? 100,
  };
}

describe("selectBills", () => {
  const rows = [
    bill({
      id: "a",
      billNo: "2",
      customerName: "Meena",
      billedOn: "2026-02-01",
      balance: 0,
      collected: 100,
      total: 100,
    }),
    bill({
      id: "b",
      billNo: "10",
      customerName: "Anitha",
      billedOn: "2026-03-01",
      balance: 400,
      total: 500,
      collected: 100,
    }),
    bill({
      id: "c",
      billNo: "3",
      customerName: "Anitha",
      billedOn: "2026-01-01",
      balance: 50,
      status: "cancelled",
    }),
  ];

  it("keeps only bills that still have a balance", () => {
    expect(selectBills(rows, "unpaid", "customer", "asc").map((row) => row.billNo)).toEqual(["10"]);
  });

  it("sorts bill numbers as numbers", () => {
    expect(selectBills(rows, "all", "bill", "asc").map((row) => row.billNo)).toEqual([
      "2",
      "3",
      "10",
    ]);
  });

  it("puts the largest balance first", () => {
    expect(selectBills(rows, "all", "balance", "desc").map((row) => row.billNo)).toEqual([
      "10",
      "3",
      "2",
    ]);
  });
});

describe("priceLine", () => {
  it("uses a typed rate and takes extra rupees off after the group discount", () => {
    expect(priceLine(1, 1000, 10)).toEqual({ rate: 1000, amount: 900 });
    expect(priceLine(1, 1000, 10, 800, 50)).toEqual({ rate: 800, amount: 670 });
    expect(priceLine(1, 1000, 10, undefined, undefined, 25)).toEqual({ rate: 1000, amount: 750 });
    expect(priceLine(1, 1000, 10, undefined, 50, 20)).toEqual({ rate: 1000, amount: 750 });
    expect(priceLine(1, 1000, 10, undefined, undefined, 0)).toEqual({ rate: 1000, amount: 1000 });
  });
});

describe("returnQuantity", () => {
  it("returns part of a line and the whole line", () => {
    expect(returnQuantity(4, 400, 1)).toEqual({ quantity: 3, amount: 300 });
    expect(returnQuantity(2, 200, 2)).toEqual({ quantity: 0, amount: 0 });
    expect(returnQuantity(1, 100, 2)).toBe("That is more than this line.");
  });
});

describe("billBook", () => {
  it("puts a bill in one book", () => {
    expect(billBook("2026-10-25")).toBe("old");
    expect(billBook("2026-10-26")).toBe("new");
    expect(billBook("2026-10-25") === billBook("2026-10-26")).toBe(false);
  });
});

describe("paymentStatus", () => {
  it("marks a fully collected bill paid and a part payment partial", () => {
    expect(paymentStatus(5445, 5445, "open")).toBe("paid");
    expect(paymentStatus(5445, 2000, "open")).toBe("partial");
    expect(paymentStatus(5445, 0, "open")).toBe("open");
  });

  it("never calls a bill with a balance paid", () => {
    expect(paymentStatus(100, 99.99, "open")).toBe("partial");
    expect(paymentStatus(0, 0, "open")).toBe("open");
    expect(paymentStatus(0, 0, "draft")).toBe("draft");
    expect(paymentStatus(5445, 0, "draft")).toBe("open");
    expect(paymentStatus(5445, 5445, "cancelled")).toBe("cancelled");
  });

  it("labels the four states for the counter", () => {
    expect(billStatusLabel("paid")).toBe("Paid");
    expect(billStatusLabel("partial")).toBe("Partially paid");
    expect(billStatusLabel("open")).toBe("Open");
    expect(billStatusLabel("cancelled")).toBe("Cancelled");
    expect(billStatusLabel("draft")).toBe("Draft");
  });
});

describe("historical paid corrections", () => {
  it("settles only an explicitly corrected paid bill without inventing collections", () => {
    expect(billSettlement(1000, 200, 50, "paid", true)).toEqual({
      collected: 200, returnCredit: 50, balance: 0, refundDue: 0, status: "paid",
      historicallyPaid: true, historicalPaidAmount: 750,
    });
    expect(billSettlement(1000, 200, 50, "paid").status).toBe("partial");
    expect(billSettlement(1000, 200, 50, "open", true)).toMatchObject({
      balance: 750, status: "partial",
    });
    expect(billSettlement(0, 0, 0, "paid", true)).toMatchObject({
      balance: 0, status: "paid", historicalPaidAmount: 0,
    });
    expect(billSettlement(100, 150, 0, "paid", true)).toMatchObject({
      balance: 0, refundDue: 50, collected: 150,
    });
  });
});

describe("collectionProblem", () => {
  it("rejects a collection above the balance", () => {
    expect(collectionProblem(100, 100.01)).toBe("Amount is more than the balance.");
    expect(collectionProblem(100, 40)).toBeNull();
  });
});

describe("return accounting", () => {
  it("settles a credit once without treating it or a promise as a collection", () => {
    const { collected, returnCredit } = paymentTotals([
      { mode: "UPI", amount: 40 },
      { mode: "PENDING", amount: 50 },
      { mode: "SALES RETURN", amount: 10 },
    ]);
    expect(billSettlement(100, collected, returnCredit, "open")).toEqual({
      collected: 40,
      returnCredit: 10,
      balance: 50,
      refundDue: 0,
      status: "partial",
    });
    expect(billSettlement(50, collected, returnCredit, "partial").status).toBe("paid");
  });

  it("shows the outstanding refund after a paid return, including fractional amounts", () => {
    expect(billSettlement(0, 90, 0, "paid")).toMatchObject({
      collected: 90,
      balance: 0,
      refundDue: 90,
    });
    expect(billSettlement(20.15, 35.05, 0.1, "paid")).toMatchObject({ balance: 0, refundDue: 15 });
    expect(billSettlement(-90, 0, 0, "open").refundDue).toBe(0);
    expect(billSettlement(0, 90, 0, "cancelled").refundDue).toBe(0);
  });
});
