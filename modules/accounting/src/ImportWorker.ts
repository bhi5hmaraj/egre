// The import worker (D9, D39): reads pending imports in the background,
// after the upload's command has committed. It polls accounting.imports
// rather than a queue: an import is pending until import.finish records
// its outcome, so an import whose process stopped mid-way is read again
// by the next one.
//
// A spreadsheet is first turned into CSV text (Spreadsheet.ts, D80); one
// that cannot be, or is too big, fails with the reason. Each import is then
// read by the Extractor, its rows are decoded (the rows that do not decode
// are dropped and counted), and import.finish records them as drafts, run
// as an agent for the person who uploaded (D39). If that person may no
// longer import, a system job records the import as failed instead.
import { Dispatcher } from "@egre/commands"
import { AgentActor, SystemActor } from "@egre/domain"
import { Cause, Context, Effect, Layer, Schedule } from "effect"
import { importFinish } from "./commands/imports.ts"
import { ExtractionFailed, Extractor, type ExtractorFile } from "./Extractor.ts"
import { decodeRows, type ImportOutcome } from "./importing.ts"
import { Imports, type PendingImport } from "./Imports.ts"
import { spreadsheetText } from "./Spreadsheet.ts"

export const extractorAgentId = "egre-import"

export class ImportWorker extends Context.Service<ImportWorker, {
  // Reads every pending import, oldest first, one at a time. Returns how
  // many it finished. Fails only when an import cannot be recorded at all
  // (the database is down); the next round tries it again.
  readonly drain: Effect.Effect<number, unknown>
}>()("egre/accounting/ImportWorker") {
  static readonly layer = Layer.effect(
    ImportWorker,
    Effect.gen(function* () {
      const imports = yield* Imports
      const extractor = yield* Extractor
      const dispatcher = yield* Dispatcher

      // The file as the extractor reads it: a PDF as it is, a spreadsheet
      // as text.
      const fileOf = Effect.fnUntraced(function* (pending: PendingImport) {
        if (pending.kind === "pdf") {
          return { kind: "pdf", filename: pending.filename, bytes: pending.bytes } satisfies ExtractorFile
        }
        const text = yield* Effect.sync(() => spreadsheetText(pending.bytes))
        if (typeof text !== "string") return yield* new ExtractionFailed({ message: text.message })
        return { kind: "spreadsheet", filename: pending.filename, text } satisfies ExtractorFile
      })

      const read = (pending: PendingImport): Effect.Effect<ImportOutcome> =>
        fileOf(pending).pipe(
          Effect.flatMap((file) => extractor.extract(file)),
          Effect.map((raw): ImportOutcome => ({ _tag: "Extracted", ...decodeRows(raw) })),
          Effect.catchTag("ExtractionFailed", (error) => Effect.succeed<ImportOutcome>({ _tag: "Failed", error: error.message })),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.as(
                Effect.logError("The extractor failed", cause),
                { _tag: "Failed", error: "AI import failed unexpectedly. Upload the file again." } as const,
              )
          ),
        )

      const job = new SystemActor({ job: "import-worker" })

      const finishOne = Effect.fn("ImportWorker.finishOne")(function* (pending: PendingImport) {
        const started = Date.now()
        const outcome = yield* read(pending)
        // One line per file read, so the logs show each import's fate.
        yield* Effect.logInfo(outcome._tag === "Extracted" ? "Import read" : "Import failed").pipe(
          Effect.annotateLogs({
            importId: pending.id,
            kind: pending.kind,
            seconds: Math.round((Date.now() - started) / 100) / 10,
            ...(outcome._tag === "Extracted"
              ? { rows: outcome.rows.length, dropped: outcome.dropped }
              : { error: outcome.error }),
          }),
        )
        const input = { ledgerId: pending.ledgerId, importId: pending.id, outcome }
        // Records the import as failed, as a job: when the agent may not.
        const failAsJob = (error: string) =>
          dispatcher.run(importFinish, { ...input, outcome: { _tag: "Failed", error } }, job).pipe(
            Effect.asVoid,
            Effect.catchTag("Conflict", () => Effect.void),
          )
        const agent = new AgentActor({ agentId: extractorAgentId, onBehalfOf: pending.uploadedBy })
        yield* dispatcher.run(importFinish, input, agent).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
            const error = Cause.findErrorOption(cause)
            const tag = error._tag === "Some" ? (error.value as { readonly _tag?: string })._tag : undefined
            // Someone finished it first: nothing left to do.
            if (tag === "Conflict") return Effect.void
            if (tag === "Forbidden") return failAsJob("The person who uploaded this file may no longer import.")
            return Effect.andThen(
              Effect.logError("Could not record what the extractor read", cause),
              failAsJob("AI import failed unexpectedly. Upload the file again."),
            )
          }),
        )
      })

      const drain = Effect.gen(function* () {
        let finished = 0
        while (true) {
          const [next] = yield* imports.pending(1)
          if (next === undefined) return finished
          yield* finishOne(next)
          finished += 1
        }
      }).pipe(Effect.withSpan("ImportWorker.drain"))

      return ImportWorker.of({ drain })
    }),
  )

  // Drains every 2 seconds for the life of the scope. A failed round is
  // logged and the next round tries again.
  static readonly layerBackground = Layer.effectDiscard(
    Effect.gen(function* () {
      const worker = yield* ImportWorker
      yield* worker.drain.pipe(
        Effect.catchCause((cause) => Effect.logWarning("The import worker could not finish a round", cause)),
        Effect.repeat(Schedule.spaced("2 seconds")),
        Effect.forkScoped,
      )
    }),
  )
}
