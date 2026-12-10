export const LEGACY_PRINT_TITLE = "LADIES COLLECTIONS - Inventory Management System";

const SHOP_ADDRESS_HTML =
  "#101/A, ARCOT ROAD, OPP TO OLD EMPLOYMENT OFFICE,<br>KAGITHAPATARAI,<br>VELLORE - 632012";

export function escapePrint(value: string): string {
  return value.replace(
    /[&<>'"]/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character] ??
      character,
  );
}

export function legacyDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  if (!year || !month || !day) return value;
  return `${day}-${month}-${year}`;
}

export function plainAmount(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function printLegacySlipInSameTab(body: string): boolean {
  return printHtmlInSameTab(`<!doctype html><html><head><meta charset="utf-8"><title>${LEGACY_PRINT_TITLE}</title><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; color: #222; font-family: Arial, sans-serif; }
    body { width: 100%; max-width: 190mm; margin: 0 auto; font-size: 9pt; }
    table { width: 100%; border-collapse: collapse; margin: 0 0 2mm; break-inside: auto; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th, td { border: 1px solid #555; padding: 2px 4px; text-align: left; vertical-align: top; }
    .center { text-align: center; }
    h3 { margin: 2mm 0; font-size: 14pt; font-weight: 600; line-height: 1.1; }
    h4 { margin: 1mm 0; font-size: 9pt; font-weight: 600; line-height: 1.15; }
    @page { size: A4 portrait; margin: 6mm; }
    @media print { html, body { width: 100%; } body { max-width: none; } }
  </style></head><body>${body}</body></html>`);
}

export function printStitchingSlipInSameTab(body: string, officeCopy = false): boolean {
  return printHtmlInSameTab(`<!doctype html><html><head><meta charset="utf-8"><title>${LEGACY_PRINT_TITLE}</title><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; color: #000; font-family: Arial, sans-serif; }
    body { width: 185mm; max-width: 100%; margin: 0 auto; font-size: 10pt; font-weight: 600; }
    table { width: 100%; border: 0; border-collapse: collapse; margin: 0 0 2mm; table-layout: fixed; break-inside: auto; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    th, td { border: 0; padding: 1.5mm 2mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; color: #000; font-weight: 600; }
    th { background: transparent; }
    .center { text-align: center; }
    h3 { margin: 1mm 0; font-size: 14pt; font-weight: 600; line-height: 1.1; }
    h4 { margin: 0.5mm 0; font-size: 9.5pt; font-weight: 600; line-height: 1.15; color: #000; }
    @page { size: A4 portrait; margin: 6mm; }
    @media print { html { width: 100%; } body { width: 185mm; max-width: 100%; margin: 0 auto; color: #000 !important; font-weight: 600; } th, td, h4 { color: #000 !important; font-weight: 600; } }
    body.stitching-print { font-size: 9pt; line-height: 1.12; font-weight: 500; }
    .stitching-print table { margin-bottom: 1.2mm; }
    .stitching-print th, .stitching-print td { padding: 1mm 1.3mm; font-size: 9pt; line-height: 1.12; }
    .stitching-print h3 { margin: 0.8mm 0; font-size: 12pt; line-height: 1.1; }
    .stitching-print h4 { margin: 0.35mm 0; font-size: 8.8pt; line-height: 1.1; }
    ${
      officeCopy
        ? `
    body.office-print { width: 100%; max-width: 185mm; margin: 0 auto; font-size: 9pt; line-height: 1.12; font-weight: 500; }
    .office-copy { width: 100%; }
    .office-copy table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0 0 1mm; break-inside: auto; }
    .office-copy thead { display: table-row-group; }
    .office-copy tr { break-inside: avoid; page-break-inside: avoid; }
    .office-copy th, .office-copy td { padding: 1mm 1.3mm; font-size: 9pt; line-height: 1.12; text-align: left; vertical-align: top; overflow-wrap: anywhere; white-space: normal; }
    .office-copy h3 { margin: 0.8mm 0; font-size: 12pt; line-height: 1.1; }
    .office-copy h4 { margin: 0.35mm 0; font-size: 8.8pt; line-height: 1.1; font-weight: 600; }
    .office-copy .details-table th { width: 34%; }
    .office-copy .measurement-table th:first-child, .office-copy .measurement-table td:first-child { width: 12%; text-align: center; }
    .office-copy .measurement-table th:nth-child(2), .office-copy .measurement-table td:nth-child(2) { width: 52%; }
    .office-copy .measurement-table th:nth-child(3), .office-copy .measurement-table td:nth-child(3) { width: 36%; }
    .office-copy .process-table th:first-child, .office-copy .process-table td:first-child { width: 14%; text-align: center; }
    .office-copy .section-heading { margin: 1mm 0 0.4mm; font-size: 8.8pt; }
    @page { size: auto; margin: 3mm; }
    @media print {
      body.office-print { width: 100%; max-width: 185mm; margin: 0 auto; color: #000 !important; font-weight: 500; }
      .office-copy th, .office-copy td, .office-copy h4 { color: #000 !important; }
    }
    `
        : ""
    }
  </style></head><body class="stitching-print ${officeCopy ? "office-print" : ""}">${body}</body></html>`);
}

/** Print a standalone document through an invisible frame in this tab. */
export function printHtmlInSameTab(html: string): boolean {
  const frame = document.createElement("iframe");
  frame.title = "Print document";
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  Object.assign(frame.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: "100vw",
    height: "100vh",
    border: "0",
    opacity: "0",
    pointerEvents: "none",
    zIndex: "-1",
  });

  let removed = false;
  const removeFrame = () => {
    if (removed) return;
    removed = true;
    window.clearTimeout(fallback);
    frame.remove();
  };
  const fallback = window.setTimeout(removeFrame, 120_000);
  document.body.appendChild(frame);

  frame.addEventListener(
    "load",
    () => {
      const printWindow = frame.contentWindow;
      if (!printWindow) {
        removeFrame();
        return;
      }
      const finish = () => window.setTimeout(removeFrame, 0);
      printWindow.addEventListener("afterprint", finish, { once: true });
      window.addEventListener("afterprint", finish, { once: true });
      const fontsReady = printWindow.document.fonts?.ready ?? Promise.resolve();
      void fontsReady
        .catch(() => undefined)
        .then(() => {
          window.requestAnimationFrame(() => {
            printWindow.focus();
            printWindow.print();
          });
        });
    },
    { once: true },
  );
  frame.srcdoc = html;
  return true;
}

export function shopHeading(address = true): string {
  return `<tr><th class="center" colspan="2"><h3>LADIES COLLECTIONS</h3>${address ? `<h4>${SHOP_ADDRESS_HTML}</h4>` : ""}</th></tr>`;
}

export function slipRow(label: string, value: string): string {
  return `<tr><th><h4>${escapePrint(label)}</h4></th><td><h4>${escapePrint(value)}</h4></td></tr>`;
}
