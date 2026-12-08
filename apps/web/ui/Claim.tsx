// Claim an invite (D48): the signed-in person becomes the member the link
// was made for, and the event shows in their list.
import { api } from "./api.ts"
import { ErrorText, Link, navigate, useAction } from "./shared.tsx"

export const Claim = (props: { readonly token: string }) => {
  const { busy, error, run } = useAction()
  return (
    <section className="card stack narrow" aria-label="Join">
      <h1>You are invited</h1>
      <p>Join to see this event or group in your list.</p>
      <ErrorText error={error} />
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const { spaceId } = await api.claim(props.token)
              navigate(`/spaces/${spaceId}`)
            })}
        >
          Join
        </button>
        <Link to="/">Not now</Link>
      </div>
    </section>
  )
}
