// How accounting plugs into the command contract (D37, D55, D76): its
// services, and which effect tags unlock them.
import { defineCommandFor } from "@egre/commands"
import { Context, Effect, Layer } from "effect"
import { Books } from "./Books.ts"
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
// `post` may append to the books. Every command may look up its ledger; a
// read runs READ ONLY, so it cannot change one.
export interface AccountingCapabilities {
  readonly read: BooksReader | Ledgers
  readonly draft: BooksReader | Ledgers
  readonly post: BooksReader | Books | Ledgers
  readonly admin: BooksReader | Ledgers
  readonly external: BooksReader | Ledgers
  readonly spend: BooksReader | Ledgers
}

// defineCommand for accounting: a `read` command that asks for Books does
// not compile.
export const defineAccountingCommand = defineCommandFor<AccountingCapabilities>()
