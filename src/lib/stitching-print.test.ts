import { describe, expect, it } from "vitest";
import type { StitchingMeasurement } from "@/lib/stitching";
import { printableMeasurements, stitchingMeasurementRowsHtml } from "./stitching-print";

describe("stitching measurement print rows", () => {
  it("prints only labeled measurements with actual values and renumbers them", () => {
    const rows = [
      { label: "Bust", value: " 34 " },
      { label: "Waist", value: "" },
      { label: "Hip", value: "   " },
      { label: "Shoulder", value: "null" },
      { label: "Sleeve", value: " Undefined " },
      { label: "Length", value: "0" },
      { label: "", value: "12" },
      { label: "Neck", value: null },
      { label: "Arm", value: undefined },
    ] as unknown as StitchingMeasurement[];

    expect(printableMeasurements(rows)).toEqual([
      { label: "Bust", value: "34" },
      { label: "Length", value: "0" },
    ]);
    expect(stitchingMeasurementRowsHtml(rows)).toBe(
      "<tr><td>1</td><td>Bust</td><td>34</td></tr><tr><td>2</td><td>Length</td><td>0</td></tr>",
    );
  });

  it("escapes labels and values in the print table", () => {
    expect(stitchingMeasurementRowsHtml([{ label: "A&B", value: "<34>" }])).toBe(
      "<tr><td>1</td><td>A&amp;B</td><td>&lt;34&gt;</td></tr>",
    );
  });
});
