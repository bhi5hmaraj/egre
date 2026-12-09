// Spreadsheets for AI import tests (D80), written by SheetJS: the formats a
// bank exports. Each sheet is its rows of cells; a Date is a date cell.
import * as XLSX from "xlsx"

export type SheetRows = ReadonlyArray<ReadonlyArray<string | number | boolean | Date | null>>

// "biff8" is the old Excel .xls; "html" is the HTML some banks save as ".xls".
export type SheetFormat = "xlsx" | "biff8" | "csv" | "html"

// Date cells are written from their UTC date and time, so a test reads the
// same date in any time zone.
const utcAsLocal = (date: Date) =>
  new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes())

// `declared`: a range each sheet claims, larger than its cells, as a sheet
// with formatted but empty rows does.
export const workbookFile = (
  sheets: Readonly<Record<string, SheetRows>>,
  format: SheetFormat = "xlsx",
  declared?: string,
): Uint8Array => {
  const book = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) {
    const cells = rows.map((row) => row.map((cell) => (cell instanceof Date ? utcAsLocal(cell) : cell)))
    const sheet = XLSX.utils.aoa_to_sheet(cells, { cellDates: true, dateNF: "dd/mm/yyyy" })
    if (declared !== undefined) sheet["!ref"] = declared
    XLSX.utils.book_append_sheet(book, sheet, name)
  }
  return new Uint8Array(XLSX.write(book, { type: "buffer", bookType: format }) as Buffer)
}

// The Coorg retreat's account, as HDFC exports it to Excel.
export const statementWorkbook = (marker = "", format: SheetFormat = "xlsx") =>
  workbookFile({
    Statement: [
      ["HDFC Bank - Account statement - Coorg retreat"],
      [],
      ["Date", "Narration", "Withdrawal Amt.", "Deposit Amt."],
      [new Date(Date.UTC(2026, 0, 10)), "RASOI RESTAURANT MADIKERI", 2400, null],
      [new Date(Date.UTC(2026, 0, 11)), "COORG HOMESTAYS ADVANCE", 9000, null],
      [new Date(Date.UTC(2026, 0, 12)), "KSRTC BUS TICKETS", 1200, null],
      ...(marker === "" ? [] : [[marker]]),
    ],
  }, format)
