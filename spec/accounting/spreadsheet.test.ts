// AI import reads spreadsheets as text (D80): which files count as which
// kind, and the text each spreadsheet becomes. The files are real ones,
// written by SheetJS in the formats banks export.
import { fileKindOf, spreadsheetLimits, spreadsheetText, zipInflatedSize } from "@egre/accounting"
import { statementWorkbook, workbookFile } from "@egre/accounting/testing"
import { assert, describe, it } from "@effect/vitest"
import { deflateRawSync } from "node:zlib"

const text = (bytes: Uint8Array) => {
  const out = spreadsheetText(bytes)
  if (typeof out !== "string") assert.fail(`expected text, got: ${out.message}`)
  return out
}
const failure = (bytes: Uint8Array) => {
  const out = spreadsheetText(bytes)
  if (typeof out === "string") assert.fail(`expected a failure, got text: ${out.slice(0, 200)}`)
  return out.message
}

const tooBig = /^This spreadsheet is too big: split it\./

const statementCsv = [
  "# Sheet: Statement",
  "HDFC Bank - Account statement - Coorg retreat",
  "Date,Narration,Withdrawal Amt.,Deposit Amt.",
  "2026-01-10,RASOI RESTAURANT MADIKERI,2400",
  "2026-01-11,COORG HOMESTAYS ADVANCE,9000",
  "2026-01-12,KSRTC BUS TICKETS,1200",
  "",
].join("\n")

describe("A spreadsheet as text", () => {
  it("an .xlsx and an old .xls give each sheet as CSV under its name, dates as YYYY-MM-DD", () => {
    assert.strictEqual(text(statementWorkbook()), statementCsv)
    assert.strictEqual(text(statementWorkbook("", "biff8")), statementCsv)
  })

  it("dates are the same in any time zone of the server", () => {
    const sheet = workbookFile({ Dates: [["When"], [new Date(Date.UTC(2026, 11, 31))], [new Date(Date.UTC(2026, 0, 1, 18, 45))]] })
    assert.strictEqual(text(sheet), "# Sheet: Dates\nWhen\n2026-12-31\n2026-01-01 18:45\n")
  })

  it("a CSV file, and the HTML some banks save as .xls, keep their values as written", () => {
    // 10/01/2026 stays as it is: it may be the 10th of January or the 1st of October.
    const csv = new TextEncoder().encode("Date,Narration,Amount\r\n10/01/2026,\"RASOI, MADIKERI\",\"2,400.00\"\r\n")
    assert.strictEqual(text(csv), "# Sheet: Sheet1\nDate,Narration,Amount\n10/01/2026,\"RASOI, MADIKERI\",\"2,400.00\"\n")
    const html = new TextEncoder().encode(
      "<html><body><table><tr><td>Date</td><td>Narration</td></tr><tr><td>10/01/2026</td><td>RASOI</td></tr></table></body></html>",
    )
    assert.strictEqual(text(html), "# Sheet: Sheet1\nDate,Narration\n10/01/2026,RASOI\n")
    // SheetJS's own CSV and HTML of the statement.
    assert.include(text(statementWorkbook("", "csv")), "10/01/2026,RASOI RESTAURANT MADIKERI,2400\n")
    assert.include(text(statementWorkbook("", "html")), "10/01/2026,RASOI RESTAURANT MADIKERI,2400\n")
  })

  it("gives every sheet with data, skips empty sheets and blank rows, and quotes as CSV does", () => {
    const book = workbookFile({
      January: [["Date", "Narration", "Amount"], [], [new Date(Date.UTC(2026, 0, 10)), 'Dinner, "Rasoi"', 2400.5]],
      Empty: [],
      Blank: [[null, null], []],
      February: [["Date", "Narration", "Amount"], [new Date(Date.UTC(2026, 1, 2)), "Line one\nline two", 100]],
    })
    assert.strictEqual(
      text(book),
      [
        "# Sheet: January",
        "Date,Narration,Amount",
        '2026-01-10,"Dinner, ""Rasoi""",2400.5',
        "",
        "# Sheet: February",
        "Date,Narration,Amount",
        '2026-02-02,"Line one\nline two",100',
        "",
      ].join("\n"),
    )
  })

  it("a spreadsheet with no data says so", () => {
    assert.strictEqual(failure(workbookFile({ Empty: [] })), "This spreadsheet has no data.")
    assert.strictEqual(failure(new TextEncoder().encode("\n\n,,\n")), "This spreadsheet has no data.")
  })

  it("refuses more sheets, rows or text than it reads at once", () => {
    const sheet = [["a", 1]]
    const sheets = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`S${i + 1}`, sheet]))
    text(workbookFile(sheets(spreadsheetLimits.sheets)))
    assert.match(failure(workbookFile(sheets(spreadsheetLimits.sheets + 1))), tooBig)

    const rows = (n: number) => Array.from({ length: n }, (_, i) => [`Row ${i}`])
    text(workbookFile({ Rows: rows(spreadsheetLimits.rows) }))
    assert.match(failure(workbookFile({ Rows: rows(spreadsheetLimits.rows + 1) })), tooBig)
    // The rows of all sheets count together.
    assert.match(failure(workbookFile({ A: rows(3_000), B: rows(3_000) })), tooBig)
    // Also in a CSV file, which SheetJS reads in full.
    const csvRows = Array.from({ length: spreadsheetLimits.rows + 1 }, (_, i) => `Row ${i}`).join("\n")
    assert.match(failure(new TextEncoder().encode(csvRows)), tooBig)

    // Blank rows do not count, and nor does a range the sheet declares but
    // does not fill.
    const spaced = Array.from({ length: spreadsheetLimits.rows * 2 }, (_, i) => (i % 2 === 0 ? [`Row ${i}`] : []))
    assert.strictEqual(text(workbookFile({ Spaced: spaced })).split("\n").length, spreadsheetLimits.rows + 2)
    assert.strictEqual(text(workbookFile({ Declared: [["a", 1]] }, "xlsx", "A1:K60000")), "# Sheet: Declared\na,1\n")

    // Few rows, but long ones.
    const wide = Array.from({ length: 100 }, () => ["x".repeat(4_100)])
    assert.match(failure(workbookFile({ Wide: wide })), tooBig)
  })

  it("refuses an .xlsx whose parts would inflate past 100 MB, before inflating them", () => {
    // A zip of one part: 101 MB of zeros, deflated to about 100 KB.
    const data = deflateRawSync(Buffer.alloc(101 * 1024 * 1024))
    const name = Buffer.from("xl/worksheets/sheet1.xml")
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(101 * 1024 * 1024, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(101 * 1024 * 1024, 24)
    central.writeUInt16LE(name.length, 28)
    const directoryAt = local.length + name.length + data.length
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(1, 8)
    end.writeUInt16LE(1, 10)
    end.writeUInt32LE(central.length + name.length, 12)
    end.writeUInt32LE(directoryAt, 16)
    const zip = Buffer.concat([local, name, data, central, name, end])
    assert.strictEqual(zipInflatedSize(zip), 101 * 1024 * 1024)
    assert.match(failure(zip), tooBig)
    // A real workbook inflates to little.
    assert.isBelow(zipInflatedSize(statementWorkbook())!, 100_000)
  })

  it("a corrupt or cut-short file fails with words a person can act on", () => {
    const unreadable = "Egre could not read this spreadsheet. Save it again as .xlsx or .csv and upload that."
    const xlsx = statementWorkbook()
    assert.strictEqual(failure(xlsx.slice(0, 2_000)), unreadable)
    const garbled = new Uint8Array(xlsx)
    for (let i = 100; i < 4_000; i++) garbled[i] = (i * 31) % 251
    assert.strictEqual(failure(garbled), unreadable)
    const xls = statementWorkbook("", "biff8")
    assert.strictEqual(failure(xls.slice(0, 600)), unreadable)
    assert.strictEqual(failure(new Uint8Array(0)), unreadable)
  })
})

describe("What kind of file an upload is", () => {
  const xlsxType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  const pdf = new TextEncoder().encode("%PDF-1.4\n%%EOF\n")
  const csv = new TextEncoder().encode("Date,Amount\n2026-01-10,100\n")
  const html = new TextEncoder().encode("<html><table><tr><td>Date</td></tr></table></html>")
  const docx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
  const random = Uint8Array.from({ length: 256 }, (_, i) => (i * 7919 + 13) % 256)

  it("a PDF by its bytes alone", () => {
    assert.strictEqual(fileKindOf({ filename: "statement.pdf", contentType: "application/pdf", bytes: pdf }), "pdf")
    assert.strictEqual(fileKindOf({ filename: "scan", bytes: pdf }), "pdf")
  })

  it("an Excel file by its bytes, and its name or media type", () => {
    assert.strictEqual(fileKindOf({ filename: "hdfc.xlsx", contentType: xlsxType, bytes: statementWorkbook() }), "xlsx")
    assert.strictEqual(fileKindOf({ filename: "HDFC.XLSX ", bytes: statementWorkbook() }), "xlsx")
    assert.strictEqual(fileKindOf({ filename: "statement", contentType: xlsxType, bytes: statementWorkbook() }), "xlsx")
    const xls = statementWorkbook("", "biff8")
    // Browsers send an .xls with no type, or as application/octet-stream.
    assert.strictEqual(fileKindOf({ filename: "hdfc.xls", contentType: "", bytes: xls }), "xls")
    assert.strictEqual(fileKindOf({ filename: "hdfc.xls", contentType: "application/octet-stream", bytes: xls }), "xls")
    assert.strictEqual(fileKindOf({ filename: "statement", contentType: "application/vnd.ms-excel", bytes: xls }), "xls")
  })

  it("text by its name or media type: CSV, or HTML or tab-separated text saved as .xls", () => {
    assert.strictEqual(fileKindOf({ filename: "sbi.csv", bytes: csv }), "csv")
    assert.strictEqual(fileKindOf({ filename: "statement", contentType: "text/csv; charset=utf-8", bytes: csv }), "csv")
    // Windows sends a .csv as application/vnd.ms-excel.
    assert.strictEqual(fileKindOf({ filename: "sbi.csv", contentType: "application/vnd.ms-excel", bytes: csv }), "csv")
    assert.strictEqual(fileKindOf({ filename: "icici.xls", contentType: "application/vnd.ms-excel", bytes: html }), "xls")
    assert.strictEqual(fileKindOf({ filename: "icici.xls", bytes: new TextEncoder().encode("Date\tAmount\n") }), "xls")
  })

  it("refuses other files: Word, random bytes, plain text, and bytes that do not match the name", () => {
    const refused = [
      { filename: "letter.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: docx },
      { filename: "letter.docx", bytes: statementWorkbook() },
      { filename: "old.doc", contentType: "application/msword", bytes: statementWorkbook("", "biff8") },
      { filename: "random.bin", contentType: "application/octet-stream", bytes: random },
      { filename: "statement.xlsx", contentType: xlsxType, bytes: random },
      { filename: "statement.csv", contentType: "text/csv", bytes: random },
      { filename: "notes.txt", contentType: "text/plain", bytes: csv },
      { filename: "statement.pdf", contentType: "application/pdf", bytes: csv },
      { filename: "statement.csv", bytes: new Uint8Array(0) },
    ]
    for (const file of refused) assert.isUndefined(fileKindOf(file), file.filename)
  })
})
