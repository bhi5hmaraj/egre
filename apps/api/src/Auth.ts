// Sign-in with Better Auth (D30, D52): email and password only, and personal
// tokens for agents through the apiKey plugin, stored only as hashes. Better
// Auth keeps its tables in its own Postgres schema, through its own pg Pool,
// and creates them with its migration API when the layer starts.
//
// This file is the only place that knows Better Auth. The rest of the edge
// sees an Actor.
import { apiKey } from "@better-auth/api-key"
import { AgentActor, Unauthenticated, UserActor, UserId } from "@egre/domain"
import { betterAuth } from "better-auth"
import { getMigrations } from "better-auth/db/migration"
import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect"
import pg from "pg"

// Better Auth signs sessions with the secret. A short one can be guessed, so
// main refuses to start without at least this many characters.
export const minSecretLength = 32

// The secret, checked at the config boundary. The message never shows the
// value.
const Secret = Schema.Redacted(
  Schema.String.check(
    Schema.isMinLength(minSecretLength, {
      message: `BETTER_AUTH_SECRET must have at least ${minSecretLength} characters`,
    }),
  ),
)

const ProxyHops = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export class AuthConfig extends Context.Service<AuthConfig, {
  readonly secret: Redacted.Redacted
  // Better Auth's database. Its migrations create a schema and tables, so
  // this is the owner role, not egre_app.
  readonly databaseUrl: Redacted.Redacted
  // The public URL of the API, such as https://api.egre.app. When absent,
  // Better Auth takes it from each request.
  readonly baseUrl: Option.Option<string>
  // D52: sign-up and sign-in attempts allowed per client address per minute.
  readonly signInsPerMinute: number
  // How many proxies we run in front of the API, each appending to
  // X-Forwarded-For. 0 means clients connect directly, and the header is
  // ignored. Behind Railway's edge proxy it is 1. The edge uses it to find
  // the client address (Server.ts).
  readonly trustedProxyHops: number
}>()("egre/api/AuthConfig") {
  static readonly layer = Layer.effect(
    AuthConfig,
    Effect.gen(function* () {
      return AuthConfig.of({
        secret: yield* Config.schema(Secret, "BETTER_AUTH_SECRET"),
        databaseUrl: yield* Config.Redacted("DATABASE_OWNER_URL"),
        baseUrl: yield* Config.option(Config.String("BETTER_AUTH_URL")),
        signInsPerMinute: yield* Config.Int("SIGN_INS_PER_MINUTE").pipe(Config.withDefault(10)),
        trustedProxyHops: yield* Config.schema(ProxyHops, "TRUSTED_PROXY_HOPS").pipe(Config.withDefault(0)),
      })
    }),
  )
}

// The Postgres schema that holds Better Auth's tables.
export const authSchema = "auth"
// Where Better Auth's own routes are mounted: sign-up, sign-in, sign-out,
// session, and the personal-token endpoints under /api-key.
export const authBasePath = "/api/auth"
// D52: passwords have at least 10 characters.
export const minPasswordLength = 10
// Personal tokens start with this, so a leaked one is easy to recognize.
export const tokenPrefix = "egre_"

// D52: the address of the client, as the edge found it (Server.ts). Better
// Auth keys the sign-in limit on it.
export const ClientAddress = Schema.String.pipe(Schema.brand("ClientAddress"))
export type ClientAddress = typeof ClientAddress.Type

// Better Auth reads the client address from this header and no other.
// `Auth.handler` sets it on every request, over any copy the client sent.
const clientAddressHeader = "x-egre-client-address"

const makeOptions = (config: AuthConfig["Service"], pool: pg.Pool) => ({
  database: pool,
  secret: Redacted.value(config.secret),
  basePath: authBasePath,
  ...Option.match(config.baseUrl, { onNone: () => ({}), onSome: (baseURL) => ({ baseURL }) }),
  emailAndPassword: { enabled: true, minPasswordLength },
  advanced: { ipAddress: { ipAddressHeaders: [clientAddressHeader] } },
  // D52: sign-in attempts are rate-limited, in production and in tests. The
  // counts live in Postgres, so every server instance shares them.
  rateLimit: {
    enabled: true,
    storage: "database" as const,
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: config.signInsPerMinute },
      "/sign-up/email": { window: 60, max: config.signInsPerMinute },
    },
  },
  telemetry: { enabled: false },
  plugins: [
    apiKey({
      defaultPrefix: tokenPrefix,
      // A token is for an agent doing real work; the plugin's default of 10
      // calls a day would stop it. Sign-in is what is rate-limited.
      rateLimit: { enabled: false },
    }),
  ],
})

const migrate = (options: ReturnType<typeof makeOptions>, pool: pg.Pool) =>
  Effect.tryPromise(() =>
    pool
      .query(`CREATE SCHEMA IF NOT EXISTS ${authSchema}`)
      .then(() => getMigrations(options))
      .then((plan) => plan.runMigrations()),
  ).pipe(Effect.orDie, Effect.withSpan("Auth.migrate"))

const decodeUserId = Schema.decodeUnknownEffect(UserId)

export class Auth extends Context.Service<Auth, {
  // Better Auth's own routes, as a Fetch handler. The edge must say who the
  // client is: there is no way in without an address.
  readonly handler: (request: Request, client: ClientAddress) => Promise<Response>
  // The user of a session cookie in these request headers.
  readonly userOf: (headers: Headers) => Effect.Effect<UserActor, Unauthenticated>
  // The agent of a personal token, acting for the user who made it (D38).
  readonly agentOf: (token: string) => Effect.Effect<AgentActor, Unauthenticated>
}>()("egre/api/Auth") {
  // Opens the pool, runs Better Auth's migrations, and closes the pool when
  // the layer is released.
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const config = yield* AuthConfig
      const pool = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new pg.Pool({
              connectionString: Redacted.value(config.databaseUrl),
              options: `-c search_path=${authSchema}`,
              application_name: "egre-auth",
            }),
        ),
        (pool) => Effect.promise(() => pool.end()),
      )
      const options = makeOptions(config, pool)
      yield* migrate(options, pool)
      const auth = betterAuth(options)

      const userOf = Effect.fn("Auth.userOf")(function* (headers: Headers) {
        const session = yield* Effect.tryPromise(() => auth.api.getSession({ headers })).pipe(Effect.orDie)
        if (session === null) return yield* new Unauthenticated()
        const userId = yield* decodeUserId(session.user.id).pipe(Effect.orDie)
        return new UserActor({ userId })
      })

      const agentOf = Effect.fn("Auth.agentOf")(function* (token: string) {
        if (token === "") return yield* new Unauthenticated()
        const result = yield* Effect.tryPromise(() => auth.api.verifyApiKey({ body: { key: token } })).pipe(
          Effect.orDie,
        )
        if (!result.valid || result.key === null) return yield* new Unauthenticated()
        const onBehalfOf = yield* decodeUserId(result.key.referenceId).pipe(Effect.orDie)
        return new AgentActor({ agentId: result.key.id, onBehalfOf })
      })

      const handler = (request: Request, client: ClientAddress) => {
        const headers = new Headers(request.headers)
        headers.set(clientAddressHeader, client)
        return auth.handler(new Request(request, { headers }))
      }

      return Auth.of({ handler, userOf, agentOf })
    }),
  )
}
