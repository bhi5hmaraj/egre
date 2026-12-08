// The Dispatcher that main runs: the one swap point for the merge.
//
// The real Dispatcher (packages/commands, wave 2) does not exist yet, so main
// runs the fake from test-support. To swap: replace `FakeDispatcher.layer`
// below with the real layer, e.g. `Dispatcher.layer` from @egre/commands.
// main provides it `infraLayer`: every database service as egre_app, Authz
// (OpenFGA) and Ids. Add the outbox there when it exists.
import type { Dispatcher } from "@egre/commands"
import type { Layer } from "effect"
import { FakeDispatcher } from "../test-support/FakeDispatcher.ts"

export const dispatcherLayer: Layer.Layer<Dispatcher> = FakeDispatcher.layer
