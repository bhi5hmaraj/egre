import { Obj } from "@egre/authz"
import { Conflict, InvalidInput, NotFound } from "@egre/domain"
import { Effect } from "effect"
import { check, defineCommand, ModuleSwitch } from "../contract.ts"
import { type In, shapeOf } from "./shared.ts"

// Spaces turn modules on (D76). space.create turns on the app's defaults, or
// the modules its caller names; this turns one on later.
export const moduleEnable = defineCommand({
  ...shapeOf("module.enable"),
  doc: "Turn a module on in an event or a group, such as accounting, which opens its books (D76). The module sets itself up through its own command, in the same transaction. Only an owner may. A module that is on already is a Conflict, and an unknown one InvalidInput. Returns what the module set up, by module id.",
  errors: [InvalidInput, NotFound, Conflict],
  scopeOf: (input) => Effect.succeed(input.spaceId),
  permission: check("can_manage_modules", (input: In<"module.enable">) => Obj.space(input.spaceId)),
  run: Effect.fn("module.enable")(function* (input: In<"module.enable">) {
    const modules = yield* ModuleSwitch
    const result = yield* modules.enable(input.spaceId, input.module)
    return { [input.module]: result }
  }),
})
