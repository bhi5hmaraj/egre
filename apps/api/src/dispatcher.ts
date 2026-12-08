// The Dispatcher that main runs: every command of the catalog (D36), plus the
// background drain of the permission outbox (D31). Edge tests use the fake in
// test-support instead.
import { AuthzOutbox, Dispatcher } from "@egre/commands"
import { Layer } from "effect"

export const dispatcherLayer = AuthzOutbox.layerBackground.pipe(Layer.provideMerge(Dispatcher.layer))
