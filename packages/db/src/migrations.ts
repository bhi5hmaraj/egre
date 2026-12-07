import { Effect, Layer } from "effect"
import { Migrator, SqlClient } from "effect/sql"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"

// Migrations are plain .sql files in packages/db/migrations, named
// <id>_<name>.sql. They run in id order, once each, through effect/sql's
// Migrator, as the owner role. The Migrator runs all pending files in one
// transaction and records them in `egre_migrations`.

export const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url))

export const migrationsTable = "egre_migrations"

// Splits a SQL file into statements. @effect/sql-pg speaks only the extended
// protocol, which takes one statement at a time. Understands -- and /* */
// comments, '...' and "..." quoting, and $tag$ ... $tag$ bodies.
export const splitStatements = (source: string): Array<string> => {
  const statements: Array<string> = []
  let start = 0
  let i = 0
  const n = source.length
  while (i < n) {
    const c = source[i]!
    const next = source[i + 1]
    if (c === "-" && next === "-") {
      const end = source.indexOf("\n", i)
      i = end === -1 ? n : end + 1
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2)
      i = end === -1 ? n : end + 2
    } else if (c === "'" || c === "\"") {
      let j = i + 1
      while (j < n) {
        if (source[j] === c) {
          if (source[j + 1] === c) j += 2
          else break
        } else j += 1
      }
      i = j + 1
    } else if (c === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(source.slice(i))
      if (tag === null) {
        i += 1
      } else {
        const end = source.indexOf(tag[0], i + tag[0].length)
        i = end === -1 ? n : end + tag[0].length
      }
    } else if (c === ";") {
      statements.push(source.slice(start, i))
      i += 1
      start = i
    } else {
      i += 1
    }
  }
  statements.push(source.slice(start))
  return statements
    .map((s) => s.trim())
    .filter((s) => s.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, "").trim().length > 0)
}

const runFile = (statements: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    for (const statement of statements) {
      yield* sql.unsafe(statement).unprepared
    }
  })

// A Migrator loader that reads .sql files from a directory.
export const fromSqlDirectory = (directory: string): Migrator.Loader =>
  Effect.try({
    try: () =>
      Fs.readdirSync(directory)
        .flatMap((file) => {
          const match = /^(\d+)_([^.]+)\.sql$/.exec(file)
          if (match === null) return []
          const statements = splitStatements(Fs.readFileSync(Path.join(directory, file), "utf8"))
          const migration: Migrator.ResolvedMigration = [Number(match[1]), match[2]!, Effect.succeed(runFile(statements))]
          return [migration]
        })
        .sort(([a], [b]) => a - b),
    catch: (cause) =>
      new Migrator.MigrationError({ kind: "Failed", cause, message: `Could not read migrations in ${directory}` }),
  })

// Runs the pending migrations against the SqlClient in context, which must be
// connected as the owner role. Returns the migrations that ran.
export const runMigrations = Migrator.make({})({
  loader: fromSqlDirectory(migrationsDirectory),
  table: migrationsTable,
})

// Runs the migrations when the layer is built. Provide it a SqlClient
// connected as the owner role, never as egre_app.
export const migrationsLayer = Layer.effectDiscard(runMigrations)
