// One handler per route. Each runs exactly one command through dispatch,
// with the path, query and body put back together into the command's input,
// except the two space reads, which SpaceReader serves.
// The core's routes are here; each module brings the handlers of its own
// (`EgreModule.api`, D76), added below by their typed value so the API's
// type knows every group has its handlers.
import { accountingApi } from "@egre/accounting"
import { CoreCatalog, SpaceReader, type SpaceView } from "@egre/commands"
import { commandRunner, coreErrors, Session } from "@egre/commands/edge"
import type { Actor } from "@egre/domain"
import { Effect, Layer, Schema } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api, coreGroups, ModuleResults } from "./Api.ts"
import { modules } from "./catalog.ts"

const runCommand = commandRunner(CoreCatalog, coreErrors)

// Each module's result, from the plain JSON the core returns to its type
// (Api.ts). A result that does not decode is a bug.
const decodeModuleResults = (results: unknown) =>
  Schema.decodeUnknownEffect(ModuleResults)(results).pipe(Effect.orDie)

// A space as SpaceReader shows it, with each module's view typed.
const decodeView = (view: SpaceView) =>
  Effect.map(decodeModuleResults(view.modules), (modules) => ({ ...view, modules }))

// The two space reads run no command: SpaceReader checks OpenFGA itself.
const readSpaces = <A, E>(read: (reader: SpaceReader["Service"], actor: Actor) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const reader = yield* SpaceReader
    const { actor } = yield* Session
    return yield* read(reader, actor)
  })

const spaces = HttpApiBuilder.group(Api, "spaces", (handlers) =>
  handlers
    .handle("list", () =>
      readSpaces((reader, actor) => Effect.flatMap(reader.list(actor), Effect.forEach(decodeView))))
    .handle("get", ({ params }) =>
      readSpaces((reader, actor) => Effect.flatMap(reader.get(actor, params.spaceId), decodeView)))
    .handle("create", ({ payload, headers }) =>
      runCommand("space.create", payload, headers["idempotency-key"]).pipe(
        Effect.flatMap((created) =>
          Effect.map(decodeModuleResults(created.modules), (modules) => ({ ...created, modules }))
        ),
      ))
    .handle("history", ({ params, query }) => runCommand("command.history", { ...params, ...query })),
)

const modulesGroup = HttpApiBuilder.group(Api, "modules", (handlers) =>
  handlers.handle("enable", ({ params, payload, headers }) =>
    runCommand("module.enable", { ...params, ...payload }, headers["idempotency-key"]).pipe(
      Effect.flatMap(decodeModuleResults),
    )),
)

const members = HttpApiBuilder.group(Api, "members", (handlers) =>
  handlers
    .handle("add", ({ params, payload, headers }) =>
      runCommand("member.add", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("update", ({ params, payload, headers }) =>
      runCommand("member.update", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("list", ({ params }) => runCommand("member.list", params)),
)

const roles = HttpApiBuilder.group(Api, "roles", (handlers) =>
  handlers
    .handle("grant", ({ params, payload, headers }) =>
      runCommand("role.grant", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("revoke", ({ params, headers }) => runCommand("role.revoke", params, headers["idempotency-key"]))
    .handle("list", ({ params }) => runCommand("role.list", params))
    .handle("set", ({ params, payload, headers }) =>
      runCommand("role.set", { ...params, ...payload }, headers["idempotency-key"]),
    ),
)

const invites = HttpApiBuilder.group(Api, "invites", (handlers) =>
  handlers
    .handle("create", ({ params, payload, headers }) =>
      runCommand("invite.create", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("claim", ({ payload, headers }) => runCommand("invite.claim", payload, headers["idempotency-key"]))
    .handle("revoke", ({ params, headers }) => runCommand("invite.revoke", params, headers["idempotency-key"])),
)

// The API and its handlers name each module by hand, and `modules` names
// them for dispatch, migrations and the model. A module whose groups the API
// lacks would have routes nobody serves, so the API holds exactly the core's
// groups and every module's, or startup fails here.
const checkGroups = Layer.effectDiscard(
  Effect.suspend(() => {
    const served = new Map<string, unknown>(Object.entries(Api.groups))
    for (const group of modules.flatMap((module) => module.api.groups)) {
      if (served.get(group.identifier) !== group) {
        return Effect.die(new Error(`The API does not serve the group "${group.identifier}" of a module`))
      }
      served.delete(group.identifier)
    }
    for (const group of coreGroups) served.delete(group.identifier)
    return served.size === 0
      ? Effect.void
      : Effect.die(new Error(`The API serves groups no module brings: ${[...served.keys()].join(", ")}`))
  }),
)

// Every module that sets itself up when turned on has a typed result in
// ModuleResults, and nothing else does, or startup fails here. Each of them
// shows that result in its space (`view`), which SpaceDetails types the same
// way, so a module without one would break the space reads.
const checkModuleResults = Layer.effectDiscard(
  Effect.suspend(() => {
    const typed = Object.keys(ModuleResults.fields).sort()
    const enabling = modules.filter((module) => module.enable !== undefined).map((module) => module.id).sort()
    const viewless = modules.filter((module) => module.enable !== undefined && module.view === undefined)
    if (viewless.length > 0) {
      return Effect.die(new Error(`The modules [${viewless.map((m) => m.id).join(", ")}] set themselves up but have no view`))
    }
    return typed.join(",") === enabling.join(",")
      ? Effect.void
      : Effect.die(new Error(`ModuleResults types [${typed.join(", ")}], but the modules with an enable command are [${enabling.join(", ")}]`))
  }),
)

export const handlersLayer = Layer.mergeAll(
  spaces,
  modulesGroup,
  members,
  roles,
  invites,
  checkGroups,
  checkModuleResults,
  accountingApi.handlers,
)
