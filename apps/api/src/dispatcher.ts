// The Dispatcher that main runs: every command of the catalog (D36), plus the
// background drain of the permission outbox (D31), with the users' emails
// from Better Auth (D48). Needs AuthConfig. Edge tests use the fake in
// test-support instead.
import { AuthzOutbox, Dispatcher } from "@egre/commands"
import { Layer } from "effect"
import { userDirectoryLayer } from "./UserDirectory.ts"

export const dispatcherLayer = AuthzOutbox.layerBackground.pipe(
  Layer.provideMerge(Dispatcher.layer),
  Layer.provide(userDirectoryLayer),
)
