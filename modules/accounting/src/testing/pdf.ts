// A small, valid one-page PDF with lines of text, for AI import tests: the
// test extractor ignores what it says, and Claude can read it.
const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`)

export const textPdf = (lines: ReadonlyArray<string>): Uint8Array => {
  const text = lines.map((line, i) => `BT /F1 11 Tf 50 ${780 - i * 16} Td (${escape(line)}) Tj ET`).join("\n")
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(text, "latin1")} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let out = "%PDF-1.4\n"
  const offsets: Array<number> = []
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"))
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, "latin1")
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, "latin1"))
}

// A statement of the Coorg retreat's account, as a bank might print it.
export const statementPdf = (marker = "") =>
  textPdf([
    "HDFC Bank - Account statement - Coorg retreat",
    "Date        Narration                         Withdrawal    Deposit",
    "10/01/2026  RASOI RESTAURANT MADIKERI           2,400.00",
    "11/01/2026  COORG HOMESTAYS ADVANCE             9,000.00",
    "12/01/2026  KSRTC BUS TICKETS                   1,200.00",
    ...(marker === "" ? [] : [marker]),
  ])
