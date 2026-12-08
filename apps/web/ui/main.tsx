// Egre's web app: sign in, your events and groups, and each one's people,
// balances and entries. Plain React; the API serves it at / (same origin).
import { type FormEvent, StrictMode, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { api, type SessionUser } from "./api.ts"
import { Claim } from "./Claim.tsx"
import { Link, navigate, useAction, useRoute, ErrorText } from "./shared.tsx"
import { SpacePage } from "./SpacePage.tsx"
import { SpacesPage } from "./SpacesPage.tsx"

const SignIn = (props: { readonly onSignedIn: (user: SessionUser) => void }) => {
  const [mode, setMode] = useState<"in" | "up">("up")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const { busy, error, run, setError } = useAction()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (mode === "up" && password.length < 10) {
      setError("Use a password of at least 10 characters.")
      return
    }
    void run(async () => {
      const { user } = mode === "up" ? await api.signUp(name.trim(), email.trim(), password) : await api.signIn(email.trim(), password)
      props.onSignedIn(user)
    })
  }

  return (
    <main className="narrow">
      <h1 className="brand-big">Egre</h1>
      <p className="muted">Shared money for groups and events, kept straight.</p>
      <form className="card stack" onSubmit={submit}>
        <h2>{mode === "up" ? "Create your account" : "Sign in"}</h2>
        {mode === "up" && (
          <label>
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
          </label>
        )}
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete={mode === "up" ? "new-password" : "current-password"}
          />
        </label>
        <ErrorText error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {mode === "up" ? "Sign up" : "Sign in"}
        </button>
        <p className="muted small">
          {mode === "up" ? "Have an account? " : "New here? "}
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode(mode === "up" ? "in" : "up")
              setError(undefined)
            }}
          >
            {mode === "up" ? "Sign in" : "Create an account"}
          </button>
        </p>
      </form>
    </main>
  )
}

const App = () => {
  const route = useRoute()
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined)

  useEffect(() => {
    api.session().then(setUser, () => setUser(null))
  }, [])

  if (user === undefined) return <p className="muted center">Loading…</p>
  if (user === null) return <SignIn onSignedIn={setUser} />

  const signOut = () => {
    void api.signOut().finally(() => {
      setUser(null)
      navigate("/")
    })
  }

  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          Egre
        </Link>
        <span className="who">
          {user.name}
          <button type="button" className="link" onClick={signOut}>
            Sign out
          </button>
        </span>
      </header>
      <main>
        {route.page === "spaces" && <SpacesPage user={user} />}
        {route.page === "space" && <SpacePage spaceId={route.spaceId} user={user} />}
        {route.page === "claim" && <Claim token={route.token} />}
      </main>
    </>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
