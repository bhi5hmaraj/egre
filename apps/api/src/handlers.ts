// One handler per route. Each runs exactly one command through dispatch,
// with the path, query and body put back together into the command's input.
import { Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "./Api.ts"
import { runCommand } from "./runCommand.ts"

const spaces = HttpApiBuilder.group(Api, "spaces", (handlers) =>
  handlers
    .handle("create", ({ payload, headers }) => runCommand("space.create", payload, headers["idempotency-key"]))
    .handle("history", ({ params, query }) => runCommand("command.history", { ...params, ...query })),
)

const members = HttpApiBuilder.group(Api, "members", (handlers) =>
  handlers
    .handle("add", ({ params, payload, headers }) =>
      runCommand("member.add", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("list", ({ params }) => runCommand("member.list", params)),
)

const roles = HttpApiBuilder.group(Api, "roles", (handlers) =>
  handlers
    .handle("grant", ({ params, payload, headers }) =>
      runCommand("role.grant", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("revoke", ({ params, headers }) => runCommand("role.revoke", params, headers["idempotency-key"])),
)

const entries = HttpApiBuilder.group(Api, "entries", (handlers) =>
  handlers
    .handle("record", ({ params, payload, headers }) =>
      runCommand("entry.record", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("reverse", ({ params, payload, headers }) =>
      runCommand("entry.reverse", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("list", ({ params, query }) => runCommand("entry.list", { ...params, ...query })),
)

const ledgers = HttpApiBuilder.group(Api, "ledgers", (handlers) =>
  handlers
    .handle("open", ({ payload, headers }) => runCommand("ledger.open", payload, headers["idempotency-key"]))
    .handle("balances", ({ params }) => runCommand("balances.get", params))
    .handle("journal", ({ params }) => runCommand("ledger.export", params)),
)

const invites = HttpApiBuilder.group(Api, "invites", (handlers) =>
  handlers
    .handle("create", ({ params, payload, headers }) =>
      runCommand("invite.create", { ...params, ...payload }, headers["idempotency-key"]),
    )
    .handle("claim", ({ payload, headers }) => runCommand("invite.claim", payload, headers["idempotency-key"]))
    .handle("revoke", ({ params, headers }) => runCommand("invite.revoke", params, headers["idempotency-key"])),
)

export const handlersLayer = Layer.mergeAll(spaces, members, roles, entries, ledgers, invites)
