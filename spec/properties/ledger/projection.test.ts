// A participant's view of the books (D6, docs/testing.md "Projections").

import { describe, expect, it } from "@effect/vitest"
import type { AccountPath, MemberRef } from "@egre/domain"
import {
  accountBalances,
  type ExportEntry,
  isMemberAccount,
  participantCanSee,
  participantView,
} from "@egre/ledger"
import { Arbitrary, Schema } from "effect"
import { type GeneratedLedger, ledger, runs } from "./generators.ts"

const options = { arbitrary: { runs: runs(200), size: 30 } }
const pick = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })))

const viewerOf = (l: GeneratedLedger, k: number): MemberRef => l.members[k % l.members.length]!

/** The view under the default visibility, or with every entry visible, or with every entry hidden. */
const visibilities = Arbitrary.schema(Schema.Literals(["default", "all", "none", "odd"]))
const canSeeFor = (mode: "default" | "all" | "none" | "odd", viewer: MemberRef) =>
  mode === "default"
    ? participantCanSee(viewer.handle)
    : mode === "all"
    ? () => true
    : mode === "none"
    ? () => false
    : (e: ExportEntry) => e.seq % 2 === 1

const isNotMember = ([account]: readonly [AccountPath, unknown]) => !isMemberAccount(account)

describe("a participant's view", () => {
  it.prop(
    "keeps the true balance of every account that is not a member account",
    [ledger(), pick, visibilities],
    ([l, k, mode]) => {
      const viewer = viewerOf(l, k)
      const view = participantView(l.entries, viewer.handle, { canSee: canSeeFor(mode, viewer) })
      expect([...accountBalances(view)].filter(isNotMember)).toEqual(
        [...accountBalances(l.entries)].filter(isNotMember),
      )
    },
    options,
  )

  it.prop(
    "keeps the viewer's own balance, and sums everyone else into Assets:Members:others",
    [ledger(), pick, visibilities],
    ([l, k, mode]) => {
      const viewer = viewerOf(l, k)
      const own = `Assets:Members:${viewer.handle}` as AccountPath
      const full = accountBalances(l.entries)
      const view = accountBalances(participantView(l.entries, viewer.handle, { canSee: canSeeFor(mode, viewer) }))
      expect(view.get(own) ?? 0).toBe(full.get(own) ?? 0)
      const others = [...full].filter(([a]) => isMemberAccount(a) && a !== own).reduce((s, [, v]) => s + v, 0)
      expect(view.get("Assets:Members:others" as AccountPath) ?? 0).toBe(others)
    },
    options,
  )

  it.prop("never contains another member's account", [ledger(), pick, visibilities], ([l, k, mode]) => {
    const viewer = viewerOf(l, k)
    const view = participantView(l.entries, viewer.handle, { canSee: canSeeFor(mode, viewer) })
    const allowed = new Set([`Assets:Members:${viewer.handle}`, "Assets:Members:others"])
    for (const t of view) {
      for (const p of t.postings) if (isMemberAccount(p.account)) expect(allowed.has(p.account)).toBe(true)
    }
  }, options)

  it.prop(
    "every transaction balances, with at least two non-zero postings",
    [ledger(), pick, visibilities],
    ([l, k, mode]) => {
      const viewer = viewerOf(l, k)
      for (const t of participantView(l.entries, viewer.handle, { canSee: canSeeFor(mode, viewer) })) {
        expect(t.postings.reduce((s, p) => s + p.amount, 0)).toBe(0)
        expect(t.postings.length).toBeGreaterThanOrEqual(2)
        for (const p of t.postings) expect(p.amount).not.toBe(0)
      }
    },
    options,
  )

  it.prop(
    "shows each visible entry once, and no hidden one except inside a monthly aggregate",
    [ledger(), pick, visibilities],
    ([l, k, mode]) => {
      const viewer = viewerOf(l, k)
      const canSee = canSeeFor(mode, viewer)
      const view = participantView(l.entries, viewer.handle, { canSee })
      const shown = view.flatMap((t) => t.tags.filter(([n]) => n === "egre-entry").map(([, v]) => Number(v)))
      const visible = l.entries.filter(canSee).map((e) => e.seq)
      // A visible entry whose postings all collapse away is left out.
      expect(shown.every((s) => visible.includes(s as ExportEntry["seq"]))).toBe(true)
      expect(new Set(shown).size).toBe(shown.length)
      const aggregates = view.filter((t) => t.tags.some(([n, v]) => n === "egre-kind" && v === "aggregate"))
      const months = aggregates.map((t) => t.date.slice(0, 7))
      expect(new Set(months).size).toBe(months.length)
      const covered = aggregates.flatMap((t) =>
        t.tags.filter(([n]) => n === "egre-covers").flatMap(([, v]) => v.split(" ").map(Number))
      )
      for (const seq of covered) expect(visible.includes(seq as ExportEntry["seq"])).toBe(false)
    },
    options,
  )

  it.prop(
    "by default, a participant sees every entry they are in",
    [ledger(), pick],
    ([l, k]) => {
      const viewer = viewerOf(l, k)
      const own = `Assets:Members:${viewer.handle}`
      const canSee = participantCanSee(viewer.handle)
      for (const e of l.entries) if (e.postings.some((p) => p.account === own)) expect(canSee(e)).toBe(true)
    },
    options,
  )

  it.prop(
    "by default, a participant never sees another member's payment, contribution, reimbursement or settlement",
    [ledger(), pick],
    ([l, k]) => {
      const viewer = viewerOf(l, k)
      const own = `Assets:Members:${viewer.handle}`
      const canSee = participantCanSee(viewer.handle)
      for (const e of l.entries) {
        const private_ = ["payment", "contribution", "reimbursement", "settlement"].includes(e.kind)
        if (private_ && !e.postings.some((p) => p.account === own)) expect(canSee(e)).toBe(false)
      }
    },
    options,
  )
})
