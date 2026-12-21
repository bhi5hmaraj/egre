// One event or group, in tabs: balances first, then expenses (and imports),
// insights, people and history (docs/spec.md, Experience). Every amount is paise until it is shown.
import { type FormEvent, useState } from "react"
import {
  api,
  type Balances,
  type Entry,
  type HistoryRow,
  type Member,
  type Role,
  type RoleHolder,
  type SessionUser,
  slugify,
} from "./api.ts"
import { ExpenseForm } from "./ExpenseForm.tsx"
import { Insights } from "./Insights.tsx"
import { ImportPanel } from "./ImportPanel.tsx"
import { importApi } from "./importApi.ts"
import { formatRupees } from "./money.ts"
import { ErrorText, Link, navigate, Section, Skeleton, type Tab, Tabs, useAction, useLoad } from "./shared.tsx"

type Names = (memberId: string | null) => string

const namesOf = (members: ReadonlyArray<Member>): Names => (memberId) =>
  members.find((m) => m.id === memberId)?.displayName ?? "Someone"

// ---------------------------------------------------------------------------
// Balances: who owes whom

// A member's balance: what their member account holds. Positive: they owe
// the group; negative: the group owes them.
const owedBy = (balances: Balances, memberId: string): number =>
  balances.members
    .filter((b) => b.memberId === memberId && b.account.startsWith("Assets:Members:"))
    .reduce((sum, b) => sum + b.amount, 0)

const BalancesView = (props: { readonly balances: Balances; readonly members: ReadonlyArray<Member> }) => {
  const name = namesOf(props.members)
  const { settlements } = props.balances
  return (
    <>
      <ul className="list balances">
        {props.members.map((member) => {
          const amount = owedBy(props.balances, member.id)
          return (
            <li key={member.id} className="balance-row">
              <span>{member.displayName}</span>
              {amount > 0 ? (
                <span className="owes">owes {formatRupees(amount)}</span>
              ) : amount < 0 ? (
                <span className="owed">is owed {formatRupees(-amount)}</span>
              ) : (
                <span className="muted">settled up</span>
              )}
            </li>
          )
        })}
      </ul>
      {settlements.length === 0 ? (
        <p className="muted">Everyone is settled up.</p>
      ) : (
        <>
          <h3>To settle up</h3>
          <ul className="list">
            {settlements.map((s) => (
              <li key={`${s.from}-${s.to}`} className="settlement">
                {name(s.from)} pays {name(s.to)} <strong>{formatRupees(s.amount)}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Entries

// What an entry is worth to a reader: the spending in it, or else the sum
// of what moved one way.
const amountOf = (entry: Entry): number => {
  const spending = entry.postings.filter((p) => p.account.startsWith("Expenses:"))
  if (spending.length > 0) return spending.reduce((sum, p) => sum + p.amount, 0)
  return entry.postings.filter((p) => p.amount > 0).reduce((sum, p) => sum + p.amount, 0)
}

// "Asha paid; Asha ₹1,000.00, Ravi ₹1,000.00": member postings by sign.
const whoOf = (entry: Entry, name: Names): string => {
  const members = entry.postings.filter((p) => p.memberId !== null && p.account.startsWith("Assets:Members:"))
  const paid = members.filter((p) => p.amount < 0).map((p) => name(p.memberId))
  const shares = members.filter((p) => p.amount > 0).map((p) => `${name(p.memberId)} ${formatRupees(p.amount)}`)
  return [paid.length > 0 ? `${paid.join(", ")} paid` : "", shares.length > 0 ? `split: ${shares.join(", ")}` : ""]
    .filter((s) => s !== "")
    .join(" · ")
}

const ReverseForm = (props: { readonly onReverse: (reason: string) => Promise<void>; readonly onCancel: () => void }) => {
  const [reason, setReason] = useState("")
  const { busy, error, run } = useAction()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(() => props.onReverse(reason.trim()))
  }
  return (
    <form className="stack inline-form" onSubmit={submit} aria-label="Reverse entry">
      <label>
        Why reverse it?
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Entered twice" required autoFocus />
      </label>
      <ErrorText error={error} />
      <div className="row">
        <button type="submit" className="danger" disabled={busy}>
          Reverse
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

const EntriesView = (props: {
  readonly entries: ReadonlyArray<Entry>
  readonly name: Names
  readonly onReverse: (entry: Entry, reason: string) => Promise<void>
}) => {
  const [reversing, setReversing] = useState<string | undefined>(undefined)
  if (props.entries.length === 0) return <p className="muted">No expenses yet.</p>
  const reversed = new Set(props.entries.flatMap((e) => (e.reversesId === null ? [] : [e.reversesId])))
  const seqOf = (id: string | null) => props.entries.find((e) => e.id === id)?.seq
  return (
    <ul className="list entries">
      {[...props.entries].reverse().map((entry) => (
        <li key={entry.id} className={reversed.has(entry.id) ? "entry is-reversed" : "entry"}>
          <div className="entry-line">
            <span className="entry-title">
              <span className="muted">#{entry.seq}</span> {entry.payee}
            </span>
            <span className="amount">{formatRupees(amountOf(entry))}</span>
          </div>
          <div className="muted small">
            {entry.date}
            {entry.kind === "reversal"
              ? ` · reverses #${seqOf(entry.reversesId) ?? "?"}: ${entry.reason ?? ""}`
              : ` · ${whoOf(entry, props.name)}`}
            {reversed.has(entry.id) && " · reversed"}
          </div>
          {entry.kind !== "reversal" && !reversed.has(entry.id) && (
            reversing === entry.id ? (
              <ReverseForm
                onReverse={async (reason) => {
                  await props.onReverse(entry, reason)
                  setReversing(undefined)
                }}
                onCancel={() => setReversing(undefined)}
              />
            ) : (
              <button type="button" className="link small" onClick={() => setReversing(entry.id)}>
                Reverse
              </button>
            )
          )}
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------------------
// Members

const AddMember = (props: { readonly spaceId: string; readonly onAdded: () => void }) => {
  const [displayName, setDisplayName] = useState("")
  const [handle, setHandle] = useState("")
  const [handleTouched, setHandleTouched] = useState(false)
  const [email, setEmail] = useState("")
  const { busy, error, run } = useAction()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await api.addMember(props.spaceId, handle.trim(), displayName.trim(), email.trim() === "" ? null : email.trim())
      setDisplayName("")
      setHandle("")
      setHandleTouched(false)
      setEmail("")
      props.onAdded()
    })
  }
  return (
    <form className="stack add-member" onSubmit={submit} aria-label="Add member">
      <h3>Add a member</h3>
      <div className="row wrap">
        <label className="grow">
          Name
          <input
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value)
              if (!handleTouched) setHandle(slugify(e.target.value))
            }}
            placeholder="Ravi Kumar"
            required
          />
        </label>
        <label className="grow">
          Handle
          <input
            value={handle}
            onChange={(e) => {
              setHandle(e.target.value)
              setHandleTouched(true)
            }}
            placeholder="ravi"
            required
          />
        </label>
      </div>
      <label>
        Email (optional)
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="ravi@example.com"
          autoComplete="off"
        />
      </label>
      <p className="muted small">With an email, they join this event when they sign in with that address.</p>
      <ErrorText error={error} />
      <button type="submit" disabled={busy}>
        Add member
      </button>
    </form>
  )
}

// Sets, changes or clears the email of a member who has not joined (D81).
const MemberEmail = (props: { readonly spaceId: string; readonly member: Member; readonly onSaved: () => void }) => {
  const [editing, setEditing] = useState(false)
  const [email, setEmail] = useState(props.member.email ?? "")
  const { busy, error, run } = useAction()
  if (!editing) {
    return (
      <button type="button" className="link small" onClick={() => setEditing(true)}>
        {props.member.email === null ? "Add email" : "Change email"}
      </button>
    )
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await api.setMemberEmail(props.spaceId, props.member.id, email.trim() === "" ? null : email.trim())
      setEditing(false)
      props.onSaved()
    })
  }
  return (
    <form className="invite" onSubmit={submit} aria-label={`Email of ${props.member.displayName}`}>
      <input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        aria-label={`Email for ${props.member.displayName}`}
        placeholder="name@example.com"
      />
      <button type="submit" disabled={busy}>
        Save
      </button>
      <button type="button" className="link small" onClick={() => setEditing(false)}>
        Cancel
      </button>
      <ErrorText error={error} />
    </form>
  )
}

const InviteLink = (props: { readonly spaceId: string; readonly member: Member }) => {
  const [link, setLink] = useState<string | undefined>(undefined)
  const { busy, error, run } = useAction()
  if (link !== undefined) {
    return (
      <div className="invite">
        <input readOnly value={link} aria-label={`Invite link for ${props.member.displayName}`} onFocus={(e) => e.target.select()} />
        <button type="button" onClick={() => void navigator.clipboard?.writeText(link)}>
          Copy
        </button>
        <p className="muted small">Send this link to {props.member.displayName}. It works once.</p>
      </div>
    )
  }
  return (
    <>
      <button
        type="button"
        className="link small"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            const { token } = await api.invite(props.spaceId, props.member.id, props.member.email)
            setLink(`${window.location.origin}/claim/${encodeURIComponent(token)}`)
          })}
      >
        Invite
      </button>
      <ErrorText error={error} />
    </>
  )
}

// A person's role in the space (D46, D82): owner over admin; a member with
// neither is a participant.
const roleOf = (holders: ReadonlyArray<RoleHolder>, userId: string | null): Role => {
  const roles = holders.find((h) => h.userId === userId)?.roles ?? []
  return roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "participant"
}

const roleLabels: Record<Role, string> = { owner: "Owner", admin: "Admin", participant: "Participant" }

// An owner sets the role of a member who has joined (D82). A refusal, such
// as the last owner stepping down, shows under it; the select keeps the role
// the person still has.
const RoleSelect = (props: {
  readonly spaceId: string
  readonly member: Member
  readonly role: Role
  readonly onChanged: () => void
}) => {
  const { busy, error, run } = useAction()
  return (
    <div className="role-pick">
      <select
        aria-label={`Role of ${props.member.displayName}`}
        value={props.role}
        disabled={busy}
        onChange={(e) => {
          const role = e.target.value as Role
          void run(async () => {
            await api.setRole(props.spaceId, props.member.id, role)
            props.onChanged()
          })
        }}
      >
        {(["owner", "admin", "participant"] as const).map((role) => (
          <option key={role} value={role}>
            {roleLabels[role]}
          </option>
        ))}
      </select>
      <ErrorText error={error} />
    </div>
  )
}

const MembersView = (props: {
  readonly spaceId: string
  readonly members: ReadonlyArray<Member>
  readonly holders: ReadonlyArray<RoleHolder>
  readonly user: SessionUser
  readonly onAdded: () => void
  readonly onRolesChanged: () => void
}) => {
  const isOwner = roleOf(props.holders, props.user.id) === "owner"
  return (
    <>
      <ul className="list">
        {props.members.map((member) => {
          const role = member.userId === null ? "participant" : roleOf(props.holders, member.userId)
          return (
            <li key={member.id} className="member">
              <div>
                <span>{member.displayName}</span> <span className="muted small">@{member.handle}</span>
                {member.userId === props.user.id ? (
                  <span className="tag">you</span>
                ) : member.userId !== null ? (
                  <span className="tag">joined</span>
                ) : member.email !== null ? (
                  <span className="tag">joins on sign-in</span>
                ) : null}
                {role !== "participant" && <span className="tag role">{roleLabels[role]}</span>}
                {member.email !== null && <div className="muted small member-email">{member.email}</div>}
              </div>
              {member.userId === null ? (
                <div className="row wrap member-actions">
                  <MemberEmail spaceId={props.spaceId} member={member} onSaved={props.onAdded} />
                  <InviteLink spaceId={props.spaceId} member={member} />
                </div>
              ) : isOwner && (
                <RoleSelect spaceId={props.spaceId} member={member} role={role} onChanged={props.onRolesChanged} />
              )}
            </li>
          )
        })}
      </ul>
      <AddMember spaceId={props.spaceId} onAdded={props.onAdded} />
    </>
  )
}

// ---------------------------------------------------------------------------
// History: the command log of the space (D40)

const roleWords: Record<Role, string> = { owner: "the owner", admin: "an admin", participant: "a participant only" }

const describe = (row: HistoryRow, members: ReadonlyArray<Member>): string => {
  const input = (row.input ?? {}) as Record<string, unknown>
  const form = (input.form ?? {}) as Record<string, unknown>
  switch (row.name) {
    case "space.create":
      return `created ${String(input.name ?? "the space")}`
    case "module.enable":
      return `turned on ${String(input.module ?? "a module")}`
    case "ledger.open":
      return "opened the books"
    case "member.add":
      return `added ${String(input.displayName ?? "a member")}`
    case "member.update":
      return input.email === null ? "removed a member's email" : `set a member's email to ${String(input.email)}`
    case "member.link":
      return "joined by signing in with their email"
    case "role.grant":
      return `gave someone the ${String(input.role ?? "")} role`
    case "role.revoke":
      return `took away someone's ${String(input.role ?? "")} role`
    case "role.set": {
      const who = members.find((m) => m.id === input.memberId)?.displayName ?? "someone"
      return `made ${who} ${roleWords[input.role as Role] ?? "a participant only"}`
    }
    case "invite.create":
      return "made an invite"
    case "invite.claim":
      return "joined with an invite"
    case "invite.revoke":
      return "revoked an invite"
    case "entry.record":
      return `recorded ${String(form.payee ?? "an entry")}${typeof form.amount === "number" ? `, ${formatRupees(form.amount)}` : ""}`
    case "entry.reverse":
      return `reversed an entry: ${String(input.reason ?? "")}`
    case "import.create":
      return typeof input.filename === "string" ? `uploaded ${input.filename}` : "uploaded a file"
    case "import.finish":
      return "finished reading a file"
    case "draft.edit":
      return "changed a draft"
    case "draft.accept":
      return "accepted a draft"
    case "draft.discard":
      return "discarded a draft"
    default:
      return row.name
  }
}

const HistoryView = (props: { readonly rows: ReadonlyArray<HistoryRow>; readonly members: ReadonlyArray<Member> }) => {
  const who = (row: HistoryRow): string => {
    const userId = row.actor._tag === "user" ? row.actor.userId : row.actor._tag === "agent" ? row.actor.onBehalfOf : null
    const member = props.members.find((m) => m.userId !== null && m.userId === userId)
    const name = member?.displayName ?? (row.actor._tag === "system" ? "Egre" : "Someone")
    return row.actor._tag === "agent" ? `An agent for ${name}` : name
  }
  // Nested commands (a module turned on by space.create) are part of their parent.
  const rows = [...props.rows].filter((r) => r.parentId === null).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  return (
    <ul className="list history">
      {rows.map((row) => (
        <li key={row.id}>
          <span className="muted small">{new Date(row.startedAt).toLocaleString()}</span>
          <div>
            {who(row)} {describe(row, props.members)}
            {row.status === "failed" && <span className="tag warn">failed</span>}
          </div>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------------------
// The page

const downloadJournal = async (ledgerId: string, slug: string) => {
  const { journal } = await api.journal(ledgerId)
  const url = URL.createObjectURL(new Blob([journal], { type: "text/plain;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = `${slug}.journal`
  document.body.append(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// The event page's tabs. Balances is the default, at /spaces/:id.
const tabsOf = (spaceId: string, toReview: number): ReadonlyArray<Tab> => {
  const base = `/spaces/${encodeURIComponent(spaceId)}`
  return [
    { id: "balances", label: "Balances", to: base },
    { id: "expenses", label: "Expenses", to: `${base}/expenses`, ...(toReview > 0 ? { badge: String(toReview) } : {}) },
    { id: "insights", label: "Insights", to: `${base}/insights` },
    { id: "people", label: "People", to: `${base}/people` },
    { id: "history", label: "History", to: `${base}/history` },
  ]
}

const Books = (props: {
  readonly spaceId: string
  readonly ledgerId: string
  readonly slug: string
  readonly tab: string
  readonly user: SessionUser
}) => {
  const { spaceId, ledgerId, tab } = props
  const [members, reloadMembers] = useLoad(() => api.members(spaceId), [spaceId])
  // Who holds which role (D82). Those who may not see the members may not
  // see this either; then no roles show.
  const [roles, reloadRoles] = useLoad(() => api.roles(spaceId), [spaceId])
  const [balances, reloadBalances] = useLoad(() => api.balances(ledgerId), [ledgerId])
  const [entries, reloadEntries] = useLoad(() => api.entries(ledgerId), [ledgerId])
  const [history, reloadHistory] = useLoad(
    () => (tab === "history" ? api.history(spaceId) : Promise.resolve([])),
    [spaceId, tab],
  )
  // Drafts from imports: the count shows on the Expenses tab. Only
  // organizers and treasurers may import (403 for everyone else).
  const [drafts, reloadDrafts] = useLoad(() => importApi.drafts(ledgerId), [ledgerId])
  const canImport = drafts.state === "ready"
  const toReview = canImport ? drafts.value.filter((d) => d.status === "pending").length : 0
  const [adding, setAdding] = useState(false)
  const download = useAction()

  const memberList = members.state === "ready" ? members.value : []
  const name = namesOf(memberList)
  const reloadMoney = () => {
    reloadBalances()
    reloadEntries()
    reloadHistory()
  }

  return (
    <>
      <div className="actions">
        <button
          type="button"
          className="primary"
          onClick={() => setAdding(true)}
          disabled={adding || memberList.length === 0}
        >
          Add an expense
        </button>
        {canImport && (
          <button
            type="button"
            onClick={() => {
              navigate(tabsOf(spaceId, 0)[1]!.to)
            }}
          >
            Import a file
          </button>
        )}
      </div>

      {adding && (
        <ExpenseForm
          ledgerId={ledgerId}
          members={memberList}
          user={props.user}
          onRecorded={() => {
            setAdding(false)
            reloadMoney()
          }}
          onCancel={() => setAdding(false)}
        />
      )}

      <Tabs label="Event sections" tabs={tabsOf(spaceId, toReview)} current={tab} />

      {tab === "balances" && (
        <Section title="Balances" loaded={balances}>
          {(value) => <BalancesView balances={value} members={memberList} />}
        </Section>
      )}

      {tab === "expenses" && (
        <>
          {/* Always there for organizers: files being read, failed ones and
              their reasons, and drafts to review. */}
          {canImport && (
            <ImportPanel
              ledgerId={ledgerId}
              members={memberList}
              onAccepted={reloadMoney}
              onDraftsChanged={reloadDrafts}
            />
          )}
          <Section title="Expenses" loaded={entries}>
            {(value) => (
              <EntriesView
                entries={value}
                name={name}
                onReverse={async (entry, reason) => {
                  await api.reverse(ledgerId, entry.id, reason)
                  reloadMoney()
                }}
              />
            )}
          </Section>
        </>
      )}

      {tab === "insights" && <Insights ledgerId={ledgerId} members={memberList} version={entries} />}

      {tab === "people" && (
        <Section title="Members" loaded={members}>
          {(value) => (
            <MembersView
              spaceId={spaceId}
              members={value}
              holders={roles.state === "ready" ? roles.value : []}
              user={props.user}
              onAdded={() => {
                reloadMembers()
                reloadRoles()
                reloadBalances()
                reloadHistory()
              }}
              onRolesChanged={() => {
                reloadRoles()
                reloadHistory()
              }}
            />
          )}
        </Section>
      )}

      {tab === "history" && (
        <section className="card" aria-label="History">
          <header className="card-head">
            <h2>History</h2>
            <a
              href={`/v1/ledgers/${ledgerId}/journal`}
              className="small"
              onClick={(e) => {
                e.preventDefault()
                void download.run(() => downloadJournal(ledgerId, props.slug))
              }}
            >
              Download journal
            </a>
          </header>
          <ErrorText error={download.error} />
          {history.state === "ready" ? (
            <HistoryView rows={history.value} members={memberList} />
          ) : history.state === "failed" ? (
            <p className="muted">{history.status === 403 ? "Only the organizers can see this for now." : history.error}</p>
          ) : (
            <Skeleton rows={5} />
          )}
          <p className="muted small">The journal opens in ledger or hledger.</p>
        </section>
      )}
    </>
  )
}

const tabIds = new Set(["balances", "expenses", "insights", "people", "history"])

export const SpacePage = (props: { readonly spaceId: string; readonly tab: string | undefined; readonly user: SessionUser }) => {
  const [details] = useLoad(() => api.space(props.spaceId), [props.spaceId])
  if (details.state === "loading") {
    return (
      <>
        <div className="sk-title" />
        <Skeleton rows={4} />
      </>
    )
  }
  if (details.state === "failed") {
    return (
      <>
        <p className="error">{details.status === 403 ? "This event is not one of yours." : details.error}</p>
        <Link to="/">Back to my events</Link>
      </>
    )
  }
  const { space, modules } = details.value
  const ledger = modules.accounting
  const tab = props.tab !== undefined && tabIds.has(props.tab) ? props.tab : "balances"
  return (
    <>
      <p className="crumbs">
        <Link to="/">My events</Link>
      </p>
      <h1>
        {space.name} <span className="tag">{space.kind === "event" ? "Event" : "Group"}</span>
      </h1>
      {ledger === undefined ? (
        <p className="muted">This space keeps no books.</p>
      ) : (
        <Books spaceId={space.id} ledgerId={ledger.id} slug={space.slug} tab={tab} user={props.user} />
      )}
    </>
  )
}
