import { beforeEach, describe, expect, it, vi } from "vitest";

const audit = vi.hoisted(() => ({
  rows: [] as { action: string; record_id: string | null; detail: unknown }[],
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        in: () => ({
          order: () => ({
            order: () => ({ range: async () => ({ data: audit.rows, error: null }) }),
          }),
        }),
      }),
    }),
  },
}));

import { historicalPaidIds, invalidateHistoricalBalances } from "./historical-bills";

const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";

beforeEach(() => {
  audit.rows = [];
  invalidateHistoricalBalances();
});

describe("historical correction audit", () => {
  it("includes only explicitly corrected bills and removes reopened bills", async () => {
    audit.rows = [
      {
        action: "historical_open_to_paid_status_correction",
        record_id: null,
        detail: { invoice_ids: [first, second] },
      },
      { action: "historical_paid_reopened", record_id: first, detail: { reason: "Confirmed due" } },
    ];
    expect([...(await historicalPaidIds())]).toEqual([second]);
  });

  it("allows a reopened bill to be corrected again", async () => {
    audit.rows = [
      { action: "historical_paid_status_correction", record_id: null, detail: { invoice_ids: [first] } },
      { action: "historical_paid_reopened", record_id: first, detail: { reason: "Confirmed due" } },
      { action: "historical_paid_status_correction", record_id: null, detail: { invoice_ids: [first] } },
    ];
    expect([...(await historicalPaidIds())]).toEqual([first]);
  });

  it("fails closed on a malformed correction record", async () => {
    audit.rows = [
      { action: "historical_open_to_paid_status_correction", record_id: null, detail: {} },
    ];
    await expect(historicalPaidIds()).rejects.toThrow("Invalid historical bill correction");
  });

  it("accepts explicitly corrected partially paid bills", async () => {
    audit.rows = [{
      action: "historical_paid_status_correction", record_id: null,
      detail: { invoice_ids: [first], previous_status: "partial" },
    }];
    expect([...(await historicalPaidIds())]).toEqual([first]);
  });
});
