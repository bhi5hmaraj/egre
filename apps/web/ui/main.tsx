// Egre's web app: sign in, your events and groups, and each one's people,
// balances and entries. Plain React; the API serves it at / (same origin).
// People sign in with Clerk (D79). The API tells the app, at runtime, which
// Clerk instance to use; in tests it says "test", and a plain form signs in.
import { ClerkProvider, SignIn, useAuth, UserButton } from "@clerk/react"
import { type FormEvent, type ReactNode, StrictMode, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import { api, ApiError, type SessionUser, type SignInConfig, setTokenSource } from "./api.ts"
import { Claim } from "./Claim.tsx"
import { ErrorText, Link, navigate, useAction, useRoute, Spinner } from "./shared.tsx"
import { SpacePage } from "./SpacePage.tsx"
import { SpacesPage } from "./SpacesPage.tsx"
import { clerkVariables, ThemeToggle, useTheme } from "./theme.tsx"
import { Tokens } from "./Tokens.tsx"

// The first screen while sign-in loads: the name, and a spinner.
const Loading = () => (
  <div className="splash" role="status" aria-label="Loading">
    <span className="brand-big">Egre</span>
    <Spinner />
  </div>
)

const Welcome = (props: { readonly children: ReactNode }) => (
  <>
    <div className="welcome-bar">
      <ThemeToggle />
    </div>
    <main className="narrow welcome">
      <h1 className="brand-big">Egre</h1>
      <p className="muted">Shared money for groups and events, kept straight.</p>
      {props.children}
    </main>
  </>
)

// The app for a signed-in person: their account from the API, then the
// page of the route. `account` is the sign-out control of the sign-in in use.
const SignedIn = (props: { readonly account: ReactNode; readonly onSignedOut: () => void }) => {
  const route = useRoute()
  const [user, setUser] = useState<SessionUser | undefined>(undefined)
  const [failed, setFailed] = useState<string | undefined>(undefined)

  useEffect(() => {
    api.me().then(setUser, (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) props.onSignedOut()
      else setFailed(error instanceof Error ? error.message : String(error))
    })
  }, [])

  if (failed !== undefined) return <ErrorText error={failed} />
  if (user === undefined) return <Loading />

  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          Egre
        </Link>
        <span className="who">
          <span className="who-name">{user.name}</span>
          <Link to="/tokens">Agent tokens</Link>
          <ThemeToggle />
          {props.account}
        </span>
      </header>
      <main>
        {route.page === "spaces" && <SpacesPage user={user} />}
        {route.page === "space" && <SpacePage spaceId={route.spaceId} tab={route.tab} user={user} />}
        {route.page === "claim" && <Claim token={route.token} />}
        {route.page === "tokens" && <Tokens />}
      </main>
    </>
  )
}

// Clerk's own sign-in and account screens. Each API call asks Clerk for a
// fresh session token.
const WithClerk = () => {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth()
  // Set while rendering, so the pages' first requests already send it.
  setTokenSource(() => getToken())
  if (!isLoaded) return <Loading />
  if (!isSignedIn) {
    // Back to the same page after sign-in, so an invite link still works.
    const here = window.location.pathname
    return (
      <Welcome>
        <SignIn routing="hash" withSignUp fallbackRedirectUrl={here} signUpFallbackRedirectUrl={here} />
      </Welcome>
    )
  }
  return <SignedIn account={<UserButton />} onSignedOut={() => void signOut()} />
}

// Test mode: the API signs anyone in by email. The token is kept in this
// browser's storage until sign-out.
const testTokenKey = "egre.testSessionToken"

const TestSignIn = (props: { readonly onSignedIn: (token: string) => void }) => {
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const { busy, error, run } = useAction()
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const { token } = await api.testSignIn(email.trim(), name.trim())
      props.onSignedIn(token)
    })
  }
  return (
    <Welcome>
      <form className="card stack" onSubmit={submit}>
        <h2>Sign in (test mode)</h2>
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
        </label>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <ErrorText error={error} />
        <button type="submit" className="primary" disabled={busy}>
          Sign in
        </button>
      </form>
    </Welcome>
  )
}

const WithTestSignIn = () => {
  const [token, setToken] = useState(() => window.localStorage.getItem(testTokenKey))
  setTokenSource(() => Promise.resolve(token))
  const signOut = () => {
    window.localStorage.removeItem(testTokenKey)
    setToken(null)
  }
  if (token === null) {
    return (
      <TestSignIn
        onSignedIn={(token) => {
          window.localStorage.setItem(testTokenKey, token)
          setToken(token)
        }}
      />
    )
  }
  const account = (
    <button
      type="button"
      className="link"
      onClick={() => {
        signOut()
        navigate("/")
      }}
    >
      Sign out
    </button>
  )
  return <SignedIn account={account} onSignedOut={signOut} />
}

const App = () => {
  // Read while rendering, so Clerk's colours follow a switch of theme.
  useTheme()
  const [config, setConfig] = useState<SignInConfig | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    api.config().then(setConfig, () => setFailed(true))
  }, [])
  if (failed) return <p className="error center">Egre could not start. Reload the page to try again.</p>
  if (config === undefined) return <Loading />
  if (config.kind === "test") return <WithTestSignIn />
  return (
    <ClerkProvider publishableKey={config.publishableKey} appearance={{ variables: clerkVariables() }}>
      <WithClerk />
    </ClerkProvider>
  )
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
