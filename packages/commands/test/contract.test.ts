// @effect-diagnostics missingEffectContext:off
// Type-level checks of the command contract. They fail at `pnpm typecheck`.
import { Books, Members } from "@egre/db"
import { LedgerId } from "@egre/domain"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { check, defineCommand } from "../src/index.ts"
import { Obj } from "@egre/authz"

const Input = Schema.Struct({ ledgerId: LedgerId })

describe("defineCommand", () => {
  it("lets a read command use Members", () => {
    const c = defineCommand({
      name: "member.list",
      doc: "List members.",
      effects: ["read"],
      input: Input,
      success: Schema.Number,
      errors: [],
      ledgerOf: (i) => i.ledgerId,
      permission: check("can_view_summary", (i: typeof Input.Type) => Obj.ledger(i.ledgerId)),
      run: (i) => Effect.gen(function* () { const m = yield* Members; return (void m, void i, 0) }),
    })
    expect(c.name).toBe("member.list")
  })

  it("refuses Books in a read command", () => {
    const c = defineCommand({
      name: "entry.sneak",
      doc: "Must not compile.",
      effects: ["read"],
      input: Input,
      success: Schema.Number,
      errors: [],
      ledgerOf: (i) => i.ledgerId,
      permission: check("can_view_summary", (i: typeof Input.Type) => Obj.ledger(i.ledgerId)),
      // @ts-expect-error a read command may not use Books (D37, D55)
      run: () => Effect.gen(function* () { const b = yield* Books; return (void b, 0) }),
    })
    expect(c.effects).toEqual(["read"])
  })
})
