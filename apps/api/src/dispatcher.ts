// The Dispatcher that main runs: every command of the core and the modules
// (D36, D76), plus the background drain of the permission outbox (D31), with
// the users' emails from Better Auth (D48). Needs AuthConfig. Edge tests use
// the fake in test-support instead.
import { AuthzOutbox, Dispatcher } from "@egre/commands"
import { Layer } from "effect"
import { defaultModules, modules } from "./catalog.ts"
import { userDirectoryLayer } from "./UserDirectory.ts"

export const dispatcherLayer = AuthzOutbox.layerBackground.pipe(
  Layer.provideMerge(Dispatcher.layer(modules, { defaultModules })),
  Layer.provide(userDirectoryLayer),
)
