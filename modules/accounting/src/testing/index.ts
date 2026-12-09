// Test layers for the accounting module.
import { TestDatabase } from "@egre/db/testing"
import { Layer } from "effect"
import { accountingLayer } from "../module.ts"

// A fresh database with every core database service, real UUIDv7 ids, and
// accounting's Books and BooksReader. Build it per test.
export const accountingTestDatabase = accountingLayer.pipe(Layer.provideMerge(TestDatabase.layerWithServices))
export * from "./pdf.ts"
export * from "./spreadsheet.ts"
