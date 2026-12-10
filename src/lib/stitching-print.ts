import type { StitchingMeasurement } from "@/lib/stitching";

/** Keep only complete, printable measurement rows without changing saved data. */
export function printableMeasurements(
  rows: readonly StitchingMeasurement[],
): StitchingMeasurement[] {
  return rows.flatMap((row) => {
    const label =
      typeof row?.label === "string" ? row.label.trim() : String(row?.label ?? "").trim();
    const value =
      typeof row?.value === "string" ? row.value.trim() : String(row?.value ?? "").trim();
    if (!label || !value || /^(null|undefined)$/i.test(value)) return [];
    return [{ label, value }];
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const escaped: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return escaped[character] ?? character;
  });
}

export function stitchingMeasurementRowsHtml(rows: readonly StitchingMeasurement[]): string {
  return printableMeasurements(rows)
    .map(
      ({ label, value }, index) =>
        `<tr><td>${index + 1}</td><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`,
    )
    .join("");
}
