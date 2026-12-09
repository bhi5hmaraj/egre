// A spreadsheet as text (D80): AI import reads an Excel or CSV file by
// turning each sheet into CSV text, which the extractor sends to Gemini as
// text. Pure: bytes in, text or the reason out.
//
// SheetJS reads the file. It never runs formulas (it reads the values the
// file saved) and never follows external links; we also ask it not to parse
// formulas, HTML or macros. Text files (CSV, and the HTML or tab-separated
// text some banks save as ".xls") keep every value as the text it is: a date
// such as 10/01/2026 is not guessed as January or October.
import * as XLSX from "xlsx"

/** The most a spreadsheet may hold: sheets with data, rows, and characters of text. */
export const spreadsheetLimits = { sheets: 5, rows: 5_000, characters: 400_000 } as const

// An xlsx file is a zip. What its parts may inflate to, at most: a 10 MB
// upload of repeated bytes could inflate to gigabytes.
const maxInflatedBytes = 100 * 1024 * 1024

export const tooBig =
  `This spreadsheet is too big: split it. Egre reads at most ${spreadsheetLimits.sheets} sheets, ` +
  `${spreadsheetLimits.rows.toLocaleString("en-IN")} rows and 400 KB of text at a time.`
export const unreadable = "Egre could not read this spreadsheet. Save it again as .xlsx or .csv and upload that."
export const passwordProtected = "This spreadsheet is protected with a password. Remove the password, save it and upload it again."
export const noRows = "This spreadsheet has no data."

/** Why a spreadsheet could not be turned into text, in words for the uploader. */
export interface SpreadsheetUnreadable {
  readonly _tag: "SpreadsheetUnreadable"
  readonly message: string
}
const refused = (message: string): SpreadsheetUnreadable => ({ _tag: "SpreadsheetUnreadable", message })

// The size an xlsx file's parts inflate to, from the zip's central
// directory: undefined when it has none (SheetJS then refuses the file), and
// Infinity for a zip64 part (over 4 GB).
export const zipInflatedSize = (bytes: Uint8Array): number | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // The end of central directory record: at least 22 bytes, at the end, after
  // a comment of up to 65,535 bytes.
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65_535); at--) {
    if (view.getUint32(at, true) !== 0x06054b50) continue
    const entries = view.getUint16(at + 10, true)
    let entry = view.getUint32(at + 16, true)
    let total = 0
    for (let i = 0; i < entries; i++) {
      if (entry + 46 > bytes.length || view.getUint32(entry, true) !== 0x02014b50) return undefined
      const size = view.getUint32(entry + 24, true)
      if (size === 0xffffffff) return Infinity
      total += size
      entry += 46 + view.getUint16(entry + 28, true) + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true)
    }
    return total
  }
  return undefined
}

// The rows SheetJS reads of each sheet, blank ones included.
const readRows = spreadsheetLimits.rows * 4

const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04

const pad = (n: number, width = 2) => String(n).padStart(width, "0")

// A date cell as YYYY-MM-DD, with the time when it has one. From Excel's
// serial number, so the server's time zone plays no part.
const serialDate = (serial: number, date1904: boolean): string | undefined => {
  const parts = XLSX.SSF.parse_date_code(serial, { date1904 })
  if (parts === undefined || parts === null || serial < 1) return undefined
  const day = `${pad(parts.y, 4)}-${pad(parts.m)}-${pad(parts.d)}`
  return parts.H === 0 && parts.M === 0 && parts.S === 0 ? day : `${day} ${pad(parts.H)}:${pad(parts.M)}`
}

const cellText = (cell: XLSX.CellObject | undefined, date1904: boolean): string => {
  if (cell === undefined || cell === null) return ""
  switch (cell.t) {
    case "s":
      return String(cell.v ?? "").trim()
    case "n": {
      const value = cell.v as number
      if (typeof cell.z === "string" && XLSX.SSF.is_date(cell.z)) {
        const date = serialDate(value, date1904)
        if (date !== undefined) return date
      }
      return (cell.w ?? String(value)).trim()
    }
    case "b":
      return cell.v === true ? "TRUE" : "FALSE"
    case "d":
      return cell.v instanceof Date
        ? `${pad(cell.v.getFullYear(), 4)}-${pad(cell.v.getMonth() + 1)}-${pad(cell.v.getDate())}`
        : String(cell.w ?? "").trim()
    default:
      // An error (#N/A) or an empty cell.
      return ""
  }
}

// One value of CSV (RFC 4180).
const csvField = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)

/**
 * Every sheet with data, as CSV text under a `# Sheet: <name>` line, or why
 * it cannot be read. Blank rows and empty sheets are left out. More than
 * `spreadsheetLimits` is refused as too big.
 */
export const spreadsheetText = (bytes: Uint8Array): string | SpreadsheetUnreadable => {
  if (bytes.length === 0) return refused(unreadable)
  if (isZip(bytes) && (zipInflatedSize(bytes) ?? 0) > maxInflatedBytes) return refused(tooBig)
  let book: XLSX.WorkBook
  try {
    // SheetJS reads a Uint8Array that is not a Buffer as numbers, not bytes.
    book = XLSX.read(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      type: "buffer",
      dense: true,
      // Text files keep their values as text.
      raw: true,
      cellDates: false,
      cellNF: true,
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
      bookVBA: false,
      bookFiles: false,
      WTF: false,
      // A sheet's range from its cells, not from the size it declares: a
      // sheet often declares rows that are only formatted.
      nodim: true,
      // Read no further than this: rows to spare for blank ones, which do
      // not count. A sheet cut short here is too big.
      sheetRows: readRows,
    })
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    return refused(/password|ECMA-376 Encrypted|EncryptionInfo|Encryption scheme/i.test(text) ? passwordProtected : unreadable)
  }
  const date1904 = book.Workbook?.WBProps?.date1904 === true
  const parts: Array<string> = []
  let sheets = 0
  let rows = 0
  let characters = 0
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name]
    if (sheet === undefined) continue
    // sheetRows cut the sheet short: it has far more rows than allowed.
    if (sheet["!fullref"] !== undefined && sheet["!fullref"] !== sheet["!ref"]) return refused(tooBig)
    const lines: Array<string> = []
    for (const row of sheet["!data"] ?? []) {
      const cells = (row ?? []).map((cell) => cellText(cell, date1904))
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop()
      if (cells.length === 0) continue
      lines.push(cells.map(csvField).join(","))
      rows += 1
      characters += lines[lines.length - 1]!.length + 1
      if (rows > spreadsheetLimits.rows || characters > spreadsheetLimits.characters) {
        return refused(tooBig)
      }
    }
    if (lines.length === 0) continue
    sheets += 1
    if (sheets > spreadsheetLimits.sheets) return refused(tooBig)
    const header = `# Sheet: ${name.replace(/[\r\n]+/g, " ")}`
    characters += header.length + 1
    if (characters > spreadsheetLimits.characters) return refused(tooBig)
    parts.push([header, ...lines].join("\n"))
  }
  if (parts.length === 0) return refused(noRows)
  return parts.join("\n\n") + "\n"
}
