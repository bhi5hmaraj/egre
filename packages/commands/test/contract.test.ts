// @effect-diagnostics missingEffectContext:off
// Type-level checks of the command contract. They fail at `pnpm typecheck`.
// A module's own services are checked in the module, as in
// modules/accounting/test/contract.test.ts.
import { Invites, Members } from "@egre/db"
import { SpaceId } from "@egre/domain"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { check, defineCommand } from "../src/index.ts"
import { Obj } from "@egre/authz"

const Input = Schema.Struct({ spaceId: SpaceId })

describe("defineCommand", () => {
  it("lets a read command use Members", () => {
    const c = defineCommand({
      name: "member.list",
      doc: "List members.",
      effects: ["read"],
      input: Input,
      success: Schema.Number,
      errors: [],
      scopeOf: (i) => Effect.succeed(i.spaceId),
      permission: check("can_view_members", (i: typeof Input.Type) => Obj.space(i.spaceId)),
      run: (i) => Effect.gen(function* () { const m = yield* Members; return (void m, void i, 0) }),
    })
    expect(c.name).toBe("member.list")
  })

  it("refuses Invites in a read command", () => {
    const c = defineCommand({
      name: "invite.sneak",
      doc: "Must not compile.",
      effects: ["read"],
      input: Input,
      success: Schema.Number,
      errors: [],
      scopeOf: (i) => Effect.succeed(i.spaceId),
      permission: check("can_view_members", (i: typeof Input.Type) => Obj.space(i.spaceId)),
      // @ts-expect-error a read command may not use Invites, which only admin unlocks (D37, D55)
      run: () => Effect.gen(function* () { const v = yield* Invites; return (void v, 0) }),
    })
    expect(c.effects).toEqual(["read"])
  })
})
