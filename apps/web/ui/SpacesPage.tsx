// "My events": the spaces I belong to, and a form to start a new one. One
// space.create opens its books too (D76).
import { type FormEvent, useState } from "react"
import { api, type SessionUser, type SpaceKind, slugify } from "./api.ts"
import { ErrorText, Link, navigate, Section, useAction, useLoad } from "./shared.tsx"

const kindLabel: Record<SpaceKind, string> = { event: "Event", group: "Group" }

const NewSpace = (props: { readonly user: SessionUser; readonly onCancel: () => void }) => {
  const [name, setName] = useState("")
  const [kind, setKind] = useState<SpaceKind>("event")
  const { busy, error, run } = useAction()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const created = await api.createSpace({
        kind,
        name: name.trim(),
        // A space is in an org of its own, so its short name only has to be
        // unique there.
        slug: slugify(name) || kind,
        handle: slugify(props.user.name) || "me",
        displayName: props.user.name,
      })
      navigate(`/spaces/${created.space.id}`)
    })
  }

  return (
    <form className="card stack" onSubmit={submit} aria-label="New event or group">
      <h2>New event or group</h2>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Coorg retreat" required autoFocus />
      </label>
      <fieldset className="choice">
        <legend>What is it?</legend>
        <label>
          <input type="radio" name="kind" checked={kind === "event"} onChange={() => setKind("event")} />
          An event: organizers keep the books
        </label>
        <label>
          <input type="radio" name="kind" checked={kind === "group"} onChange={() => setKind("group")} />
          A group: friends who share costs
        </label>
      </fieldset>
      <ErrorText error={error} />
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>
          Create
        </button>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

export const SpacesPage = (props: { readonly user: SessionUser }) => {
  const [spaces] = useLoad(() => api.spaces(), [])
  const [creating, setCreating] = useState(false)

  return (
    <>
      <h1>My events</h1>
      {creating ? (
        <NewSpace user={props.user} onCancel={() => setCreating(false)} />
      ) : (
        <button type="button" className="primary" onClick={() => setCreating(true)}>
          New event or group
        </button>
      )}
      <Section title="Your events and groups" loaded={spaces}>
        {(list) =>
          list.length === 0 ? (
            <p className="muted">Nothing yet. Create an event or a group to start.</p>
          ) : (
            <ul className="list">
              {list.map(({ space, roles }) => (
                <li key={space.id}>
                  <Link to={`/spaces/${space.id}`} className="list-link">
                    <span className="list-title">{space.name}</span>
                    <span className="muted small">
                      {kindLabel[space.kind]}
                      {roles.includes("owner") ? " · you own it" : roles.includes("organizer") ? " · you organize it" : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        }
      </Section>
    </>
  )
}
