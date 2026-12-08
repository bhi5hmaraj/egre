// How accounting plugs into the command contract (D37, D55, D76): its
// services, and which effect tags unlock them.
import { defineCommandFor } from "@egre/commands"
import { Context, Effect, Layer } from "effect"
import { Books } from "./Books.ts"
import type { Drafts } from "./Drafts.ts"
import type { Imports } from "./Imports.ts"
import type { Ledgers } from "./Ledgers.ts"

// A read-only view of the books. Every command of the module may read.
export class BooksReader extends Context.Service<BooksReader, Pick<
  Books["Service"],
  "get" | "list" | "accountBalances" | "memberBalances" | "insights"
>>()("egre/accounting/BooksReader") {
  static readonly layer = Layer.effect(
    BooksReader,
    Effect.gen(function* () {
      const books = yield* Books
      return BooksReader.of({
        get: books.get,
        list: books.list,
        accountBalances: books.accountBalances,
        memberBalances: books.memberBalances,
        insights: books.insights,
      })
    }),
  )
}

// What each tag adds to the core's services for an accounting command. Only
// `post` may append to the books. Every command may look up its ledger, its
// imports and its drafts; a read runs READ ONLY, so it cannot change them.
type Records = BooksReader | Ledgers | Imports | Drafts
export interface AccountingCapabilities {
  readonly read: Records
  readonly draft: Records
  readonly post: Records | Books
  readonly admin: Records
  readonly external: Records
  readonly spend: Records
}

// defineCommand for accounting: a `read` command that asks for Books does
// not compile.
export const defineAccountingCommand = defineCommandFor<AccountingCapabilities>()
