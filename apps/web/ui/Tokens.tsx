// Personal tokens (D52, D79): a person makes one for an agent, which uses
// it with Egre's MCP server and acts for them. The token is shown once.
import { type FormEvent, useEffect, useState } from "react"
import { api, type PersonalToken } from "./api.ts"
import { ErrorText, useAction } from "./shared.tsx"

export const Tokens = () => {
  const [tokens, setTokens] = useState<ReadonlyArray<PersonalToken> | undefined>(undefined)
  const [name, setName] = useState("")
  const [made, setMade] = useState<string | undefined>(undefined)
  const { busy, error, run } = useAction()

  const load = () => run(async () => setTokens(await api.tokens()))
  useEffect(() => {
    void load()
  }, [])

  const create = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const created = await api.createToken(name.trim())
      setMade(created.token)
      setName("")
      setTokens(await api.tokens())
    })
  }

  return (
    <section className="card stack narrow" aria-label="Agent tokens">
      <h1>Agent tokens</h1>
      <p className="muted">
        An agent, such as Claude, uses a token with Egre's MCP server at <code>/mcp</code>. It acts for you: it can
        read and add drafts, never post money.
      </p>
      <form className="row wrap token-form" onSubmit={create} aria-label="New token">
        <label className="grow">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </label>
        <button type="submit" className="primary" disabled={busy || name.trim() === ""}>
          Make a token
        </button>
      </form>
      {made !== undefined && (
        <div className="stack">
          <p>Copy it now. It is not shown again.</p>
          <input readOnly value={made} aria-label="Your new token" onFocus={(e) => e.target.select()} />
        </div>
      )}
      <ErrorText error={error} />
      {tokens !== undefined && tokens.length === 0 && <p className="muted">No tokens.</p>}
      <ul className="stack">
        {tokens?.map((token) => (
          <li key={token.id} className="row">
            <span>
              {token.name} <span className="muted small">made {token.createdAt.slice(0, 10)}</span>
            </span>
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api.revokeToken(token.id)
                  setTokens(await api.tokens())
                })}
            >
              Revoke
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
