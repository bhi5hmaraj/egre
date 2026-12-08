import { Schema } from "effect"
import { NewEntry } from "../records.ts"

// The canonical serialization of an entry (D3, D59): the schema's encoded
// form as JSON, with object keys in sorted order and no whitespace. The same
// entry always gives the same text, so a hash chain can hash it later (D10).

const encode = Schema.encodeSync(NewEntry)
const decode = Schema.decodeUnknownSync(NewEntry)

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sortKeys(record[key])]),
    )
  }
  return value
}

/** The canonical text of an entry. */
export const canonicalEntry = (entry: NewEntry): string => JSON.stringify(sortKeys(encode(entry)))

/**
 * Reads canonical text back into an entry. The text must come from
 * `canonicalEntry`; anything else is a bug, and throws.
 */
export const decodeCanonicalEntry = (text: string): NewEntry => decode(JSON.parse(text))
