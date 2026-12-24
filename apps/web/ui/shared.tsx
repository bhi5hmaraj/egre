// Small pieces every page uses: a tiny router over the History API, a hook
// that loads data, and the way errors are shown.
import { type ReactNode, useCallback, useEffect, useState } from "react"
import { ApiError, type Member } from "./api.ts"

// ---------------------------------------------------------------------------
// Routing: /, /spaces/:id[/:tab] and /claim/:token. The API serves index.html for
// any other path, so a reload keeps the page.

export type Route =
  | { readonly page: "spaces" }
  | { readonly page: "space"; readonly spaceId: string; readonly tab: string | undefined }
  | { readonly page: "claim"; readonly token: string }
  | { readonly page: "tokens" }

export const routeOf = (path: string): Route => {
  const space = /^\/spaces\/([^/]+)(?:\/([a-z]+))?\/?$/.exec(path)
  if (space !== null) return { page: "space", spaceId: decodeURIComponent(space[1]!), tab: space[2] }
  const claim = /^\/claim\/([^/]+)\/?$/.exec(path)
  if (claim !== null) return { page: "claim", token: decodeURIComponent(claim[1]!) }
  if (/^\/tokens\/?$/.test(path)) return { page: "tokens" }
  return { page: "spaces" }
}

export const navigate = (path: string): void => {
  window.history.pushState(null, "", path)
  window.dispatchEvent(new PopStateEvent("popstate"))
}

export const useRoute = (): Route => {
  const [route, setRoute] = useState(() => routeOf(window.location.pathname))
  useEffect(() => {
    const update = () => setRoute(routeOf(window.location.pathname))
    window.addEventListener("popstate", update)
    return () => window.removeEventListener("popstate", update)
  }, [])
  return route
}

export const Link = (props: {
  readonly to: string
  readonly children: ReactNode
  readonly className?: string
  readonly current?: boolean
}) => (
  <a
    href={props.to}
    className={props.className}
    aria-current={props.current === true ? "page" : undefined}
    onClick={(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
      event.preventDefault()
      navigate(props.to)
    }}
  >
    {props.children}
  </a>
)

// ---------------------------------------------------------------------------
// Loading data

export type Loaded<A> =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: string; readonly status: number }
  | { readonly state: "ready"; readonly value: A }

export const messageOf = (error: unknown): string =>
  error instanceof ApiError ? error.message : "Something went wrong. Check your connection and try again."

// Loads once, and again when `reload` is called or a dependency changes.
export const useLoad = <A,>(load: () => Promise<A>, deps: ReadonlyArray<unknown>) => {
  const [loaded, setLoaded] = useState<Loaded<A>>({ state: "loading" })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    load().then(
      (value) => live && setLoaded({ state: "ready", value }),
      (error: unknown) =>
        live &&
        setLoaded({
          state: "failed",
          error: messageOf(error),
          status: error instanceof ApiError ? error.status : 0,
        }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  const reload = useCallback(() => setTick((t) => t + 1), [])
  return [loaded, reload] as const
}

// Runs a form's action, keeping its error and whether it is busy.
export const useAction = () => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await action()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, setError, run }
}

export const ErrorText = (props: { readonly error: string | undefined }) =>
  props.error === undefined ? null : (
    <p className="error" role="alert">
      {props.error}
    </p>
  )

// A row of tabs. Each is a link with its own URL, so a reload or a shared
// link opens the same tab.
export type Tab = { readonly id: string; readonly label: string; readonly to: string; readonly badge?: string }

export const Tabs = (props: { readonly label: string; readonly tabs: ReadonlyArray<Tab>; readonly current: string }) => (
  <nav className="tabs" aria-label={props.label}>
    {props.tabs.map((tab) => (
      <Link key={tab.id} to={tab.to} className={tab.id === props.current ? "tab on" : "tab"} current={tab.id === props.current}>
        {tab.label}
        {tab.badge !== undefined && <span className="badge">{tab.badge}</span>}
      </Link>
    ))}
  </nav>
)

// While data loads: grey lines in the shape of what is coming, so the page
// does not jump when it arrives.
export const Skeleton = (props: { readonly rows?: number }) => (
  <div className="skeleton" role="status" aria-label="Loading">
    {Array.from({ length: props.rows ?? 3 }, (_, i) => (
      <div key={i} className="sk-row">
        <span className="sk-line" style={{ width: `${55 - ((i * 13) % 25)}%` }} />
        <span className="sk-line short" />
      </div>
    ))}
  </div>
)

export const Spinner = () => <span className="spinner" aria-hidden="true" />

// A section whose data loads on its own: a spinner, an error, or the data.
export const Section = <A,>(props: {
  readonly title: string
  readonly loaded: Loaded<A>
  readonly actions?: ReactNode
  readonly children: (value: A) => ReactNode
}) => (
  <section className="card" aria-label={props.title}>
    <header className="card-head">
      <h2>{props.title}</h2>
      {props.actions}
    </header>
    {props.loaded.state === "loading" && <Skeleton />}
    {props.loaded.state === "failed" && (
      <p className="muted">
        {props.loaded.status === 403 ? "Only the organizers can see this for now." : props.loaded.error}
      </p>
    )}
    {props.loaded.state === "ready" && props.children(props.loaded.value)}
  </section>
)

// Today as YYYY-MM-DD, in the person's own time zone.
export const today = (): string => {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

// A member's name by id, for lists that hold member ids.
export type Names = (memberId: string | null) => string

export const namesOf = (members: ReadonlyArray<Member>): Names => (memberId) =>
  members.find((m) => m.id === memberId)?.displayName ?? "Someone"

// "2026-01-10" -> "10 Jan".
export const shortDate = (date: string): string =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })

// The categories people pick from. Each has its own chip colour in style.css.
export const categories = ["Food", "Accommodation", "Travel", "Activities", "Supplies", "Other"] as const

const chipClass = (category: string): string =>
  (categories as ReadonlyArray<string>).includes(category) ? `chip cat-${category.toLowerCase()}` : "chip cat-other"

export const CategoryChip = (props: { readonly category: string }) => (
  <span className={chipClass(props.category)}>{props.category}</span>
)
