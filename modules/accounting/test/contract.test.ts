// @effect-diagnostics missingEffectContext:off
// Type-level checks of accounting's capabilities (D37, D55, D76). They fail
// at `pnpm typecheck`: a module's services reach only the commands whose
// tags unlock them.
import { check } from "@egre/commands"
import { LedgerId } from "@egre/domain"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { AccountingObj, Books, BooksReader, defineAccountingCommand } from "../src/index.ts"

const Input = Schema.Struct({ ledgerId: LedgerId })

describe("defineAccountingCommand", () => {
  it("lets a read command use BooksReader", () => {
    const c = defineAccountingCommand({
      name: "entry.peek",
      doc: "Read the books.",
      effects: ["read"],
      input: Input,
      success: Schema.Number,
      errors: [],
      scopeOf: () => Effect.succeed(null),
      permission: check("can_view_summary", (i: typeof Input.Type) => AccountingObj.ledger(i.ledgerId)),
      run: () => Effect.gen(function* () { const b = yield* BooksReader; return (void b, 0) }),
    })
    expect(c.effects).toEqual(["read"])
  })

  it("lets a post command use Books", () => {
    const c = defineAccountingCommand({
      name: "entry.post",
      doc: "Write to the books.",
      effects: ["post"],
      input: Input,
      success: Schema.Number,
      errors: [],
      scopeOf: () => Effect.succeed(null),
      permission: check("can_record_money", (i: typeof Input.Type) => AccountingObj.ledger(i.ledgerId)),
      run: () => Effect.gen(function* () { const b = yield* Books; return (void b, 0) }),
    })
    expect(c.effects).toEqual(["post"])
  })

  it("refuses Books in a read command", () => {
    const c = defineAccountingCommand({
      name: "entry.sneak",
      doc: "Must not compile.",
      effects: ["read"],
      input: Input,
      success: Schema.Number,
      errors: [],
      scopeOf: () => Effect.succeed(null),
      permission: check("can_view_summary", (i: typeof Input.Type) => AccountingObj.ledger(i.ledgerId)),
      // @ts-expect-error a read command may not use Books (D37, D55)
      run: () => Effect.gen(function* () { const b = yield* Books; return (void b, 0) }),
    })
    expect(c.effects).toEqual(["read"])
  })
})
