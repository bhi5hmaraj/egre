// OpenFGA's HTTP API, as far as Egre uses it. This is the adapter: it knows
// paths, request bodies and status codes, and nothing about Egre's model.
// `Authz` is built on it.
//
// Failures: a transient failure (network, timeout, 429, 5xx) is retried with
// a named policy (D57). Whatever is left, and every other failure, is a
// defect: no caller can act on it (D54).
import { Retry } from "@egre/domain"
import { Cause, Context, Effect, Layer, Option, Redacted, Schedule, Schema, Semaphore } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { FgaConfig } from "./FgaConfig.ts"
import { AuthorizationModel } from "./model.ts"
import { TupleCondition, TupleKey } from "./tuples.ts"

export class OpenFgaError extends Schema.TaggedError<OpenFgaError>()("OpenFgaError", {
  operation: Schema.String,
  status: Schema.optionalKey(Schema.Number),
  code: Schema.optionalKey(Schema.String),
  message: Schema.String,
  transient: Schema.Boolean,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

// The parts of a tuple key a delete or a check names. Conditions are not
// part of a tuple's identity.
const keyOf = (t: TupleKey) => ({ user: t.user, relation: t.relation, object: t.object })

const encodeTuple = (t: TupleKey) =>
  t.condition === undefined
    ? keyOf(t)
    : {
        ...keyOf(t),
        condition: t.condition.context === undefined
          ? { name: t.condition.name }
          : { name: t.condition.name, context: t.condition.context },
      }

const ErrorBody = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
})

const CreateStoreResponse = Schema.Struct({ id: Schema.String })
const WriteModelResponse = Schema.Struct({ authorization_model_id: Schema.String })
const ReadModelsResponse = Schema.Struct({
  authorization_models: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      schema_version: Schema.String,
      type_definitions: Schema.Array(Schema.Json),
      conditions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
})
const CheckResponse = Schema.Struct({ allowed: Schema.Boolean })
const ListObjectsResponse = Schema.Struct({ objects: Schema.Array(Schema.String) })
// OpenFGA sends null for a missing condition or context.
const WireTupleKey = Schema.Struct({
  user: Schema.String,
  relation: Schema.String,
  object: Schema.String,
  condition: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.String,
        context: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Json))),
      }),
    ),
  ),
})
const fromWire = (k: typeof WireTupleKey.Type): TupleKey =>
  new TupleKey({
    user: k.user,
    relation: k.relation,
    object: k.object,
    ...(k.condition == null
      ? {}
      : {
        condition: new TupleCondition(
          k.condition.context == null
            ? { name: k.condition.name }
            : { name: k.condition.name, context: k.condition.context },
        ),
      }),
  })
const ReadResponse = Schema.Struct({
  tuples: Schema.Array(Schema.Struct({ key: WireTupleKey })),
  continuation_token: Schema.optionalKey(Schema.String),
})
const Empty = Schema.Unknown

export interface StoredModel {
  readonly id: string
  readonly model: AuthorizationModel
}

export interface CheckRequest {
  readonly modelId: string
  readonly tuple: TupleKey
  readonly context: Readonly<Record<string, Schema.Json>>
  readonly contextualTuples: ReadonlyArray<TupleKey>
}

export interface ListObjectsRequest {
  readonly modelId: string
  readonly user: string
  readonly relation: string
  readonly type: string
  readonly context: Readonly<Record<string, Schema.Json>>
  readonly contextualTuples: ReadonlyArray<TupleKey>
}

export interface WriteRequest {
  readonly modelId: string
  readonly writes: ReadonlyArray<TupleKey>
  readonly deletes: ReadonlyArray<TupleKey>
}

export interface ReadFilter {
  readonly user?: string
  readonly relation?: string
  // At least "type:" when user is given (an OpenFGA rule).
  readonly object?: string
}

// OpenFGA's default limit of tuples in one Write call.
export const maxTuplesPerWrite = 100

// At most this many calls to OpenFGA run at once (D56).
const maxConcurrentCalls = 32

export class OpenFga extends Context.Service<
  OpenFga,
  {
    readonly apiUrl: string
    readonly createStore: (name: string) => Effect.Effect<string>
    readonly deleteStore: (storeId: string) => Effect.Effect<void>
    readonly writeModel: (storeId: string, model: AuthorizationModel) => Effect.Effect<string>
    readonly latestModel: (storeId: string) => Effect.Effect<Option.Option<StoredModel>>
    readonly check: (storeId: string, request: CheckRequest) => Effect.Effect<boolean>
    readonly listObjects: (storeId: string, request: ListObjectsRequest) => Effect.Effect<ReadonlyArray<string>>
    // Idempotent: writing a tuple that exists, or deleting one that does not,
    // is not an error. At most `maxTuplesPerWrite` tuples, writes and deletes
    // together; one call is atomic.
    readonly write: (storeId: string, request: WriteRequest) => Effect.Effect<void>
    // Every page of tuples that match the filter.
    readonly read: (storeId: string, filter: ReadFilter) => Effect.Effect<ReadonlyArray<TupleKey>>
  }
>()("egre/authz/OpenFga") {
  static readonly make = Effect.fnUntraced(function* (options: {
    readonly apiUrl: string
    readonly apiToken?: Option.Option<Redacted.Redacted> | undefined
  }) {
    const token = options.apiToken ?? Option.none()
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.mapRequest((request) => {
        const withBase = request.pipe(HttpClientRequest.prependUrl(options.apiUrl), HttpClientRequest.acceptJson)
        return Option.match(token, {
          onNone: () => withBase,
          onSome: (t) => HttpClientRequest.bearerToken(withBase, Redacted.value(t)),
        })
      }),
    )
    const semaphore = yield* Semaphore.make(maxConcurrentCalls)

    type Kind = keyof typeof Retry.openFgaTimeouts
    const policies: Record<Kind, Schedule.Schedule<unknown, unknown>> = {
      read: Retry.openFgaRead,
      write: Retry.openFga,
      setup: Retry.openFgaSetup,
    }

    // One call: send, decode a 2xx body or fail with OpenFGA's error, then
    // time out, retry and die as the kind of call asks.
    const send = <S extends Schema.ConstraintDecoder<unknown>>(
      operation: string,
      kind: Kind,
      request: HttpClientRequest.HttpClientRequest,
      schema: S,
    ): Effect.Effect<S["Type"]> =>
      client.execute(request).pipe(
        Effect.mapError(
          (cause) =>
            new OpenFgaError({ operation, message: cause.message, transient: HttpClient.isTransientError(cause), cause }),
        ),
        Effect.flatMap((response) =>
          response.status >= 200 && response.status < 300
            ? HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                Effect.mapError(
                  (cause) => new OpenFgaError({ operation, message: "unexpected response", transient: false, cause }),
                ),
              )
            : HttpClientResponse.schemaBodyJson(ErrorBody)(response).pipe(
                Effect.orElseSucceed(() => ({}) as typeof ErrorBody.Type),
                Effect.flatMap((body) =>
                  Effect.fail(
                    new OpenFgaError({
                      operation,
                      status: response.status,
                      ...(body.code === undefined ? {} : { code: body.code }),
                      message: body.message ?? `HTTP ${response.status}`,
                      transient: HttpClient.isTransientResponse(response),
                    }),
                  ),
                ),
              ),
        ),
        Effect.timeout(Retry.openFgaTimeouts[kind].attempt),
        Effect.retry({
          schedule: policies[kind],
          while: (e) => Cause.isTimeoutError(e) || e.transient,
        }),
        Effect.timeout(Retry.openFgaTimeouts[kind].total),
        semaphore.withPermits(1),
        Effect.orDie,
      )

    const post = (path: string, body: unknown) => HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body))

    const createStore = Effect.fn("OpenFga.createStore")(function* (name: string) {
      const store = yield* send("createStore", "setup", post("/stores", { name }), CreateStoreResponse)
      return store.id
    })

    const deleteStore = Effect.fn("OpenFga.deleteStore")(function* (storeId: string) {
      yield* send("deleteStore", "setup", HttpClientRequest.make("DELETE")(`/stores/${storeId}`), Empty)
    })

    const writeModel = Effect.fn("OpenFga.writeModel")(function* (storeId: string, model: AuthorizationModel) {
      const written = yield* send(
        "writeModel",
        "setup",
        post(`/stores/${storeId}/authorization-models`, model),
        WriteModelResponse,
      )
      return written.authorization_model_id
    })

    const latestModel = Effect.fn("OpenFga.latestModel")(function* (storeId: string) {
      const page = yield* send(
        "latestModel",
        "setup",
        HttpClientRequest.get(`/stores/${storeId}/authorization-models`).pipe(
          HttpClientRequest.setUrlParam("page_size", "1"),
        ),
        ReadModelsResponse,
      )
      return Option.map(Option.fromNullishOr(page.authorization_models[0]), ({ id, ...model }): StoredModel => ({
        id,
        model,
      }))
    })

    const check = Effect.fn("OpenFga.check")(function* (storeId: string, request: CheckRequest) {
      const response = yield* send(
        "check",
        "read",
        post(`/stores/${storeId}/check`, {
          authorization_model_id: request.modelId,
          tuple_key: keyOf(request.tuple),
          context: request.context,
          ...(request.contextualTuples.length === 0
            ? {}
            : { contextual_tuples: { tuple_keys: request.contextualTuples.map(encodeTuple) } }),
        }),
        CheckResponse,
      )
      return response.allowed
    })

    const listObjects = Effect.fn("OpenFga.listObjects")(function* (storeId: string, request: ListObjectsRequest) {
      const response = yield* send(
        "listObjects",
        "read",
        post(`/stores/${storeId}/list-objects`, {
          authorization_model_id: request.modelId,
          user: request.user,
          relation: request.relation,
          type: request.type,
          context: request.context,
          ...(request.contextualTuples.length === 0
            ? {}
            : { contextual_tuples: { tuple_keys: request.contextualTuples.map(encodeTuple) } }),
        }),
        ListObjectsResponse,
      )
      return response.objects
    })

    const write = Effect.fn("OpenFga.write")(function* (storeId: string, request: WriteRequest) {
      if (request.writes.length + request.deletes.length > maxTuplesPerWrite) {
        return yield* Effect.die(new Error(`OpenFga.write takes at most ${maxTuplesPerWrite} tuples in one call`))
      }
      if (request.writes.length === 0 && request.deletes.length === 0) return
      yield* send(
        "write",
        "write",
        post(`/stores/${storeId}/write`, {
          authorization_model_id: request.modelId,
          ...(request.writes.length === 0
            ? {}
            : { writes: { tuple_keys: request.writes.map(encodeTuple), on_duplicate: "ignore" } }),
          ...(request.deletes.length === 0
            ? {}
            : { deletes: { tuple_keys: request.deletes.map(keyOf), on_missing: "ignore" } }),
        }),
        Empty,
      )
    })

    const read = Effect.fn("OpenFga.read")(function* (storeId: string, filter: ReadFilter) {
      const tuples: Array<TupleKey> = []
      let token: string | undefined = undefined
      do {
        const page: typeof ReadResponse.Type = yield* send(
          "read",
          "read",
          post(`/stores/${storeId}/read`, {
            ...(filter.user === undefined && filter.relation === undefined && filter.object === undefined
              ? {}
              : { tuple_key: filter }),
            page_size: 100,
            ...(token === undefined ? {} : { continuation_token: token }),
          }),
          ReadResponse,
        )
        tuples.push(...page.tuples.map((t) => fromWire(t.key)))
        token = page.continuation_token === undefined || page.continuation_token === "" ? undefined : page.continuation_token
      } while (token !== undefined)
      return tuples
    })

    return OpenFga.of({
      apiUrl: options.apiUrl,
      createStore,
      deleteStore,
      writeModel,
      latestModel,
      check,
      listObjects,
      write,
      read,
    })
  })

  // Reads the URL and key from FgaConfig.
  static readonly layer = Layer.effect(
    OpenFga,
    Effect.gen(function* () {
      const config = yield* FgaConfig
      return yield* OpenFga.make({ apiUrl: config.apiUrl, apiToken: config.apiToken })
    }),
  )

  // For a server whose address is known when the layer is built, such as a
  // test container.
  static readonly layerAt = (options: { readonly apiUrl: string; readonly apiToken?: Redacted.Redacted }) =>
    Layer.effect(
      OpenFga,
      OpenFga.make({ apiUrl: options.apiUrl, apiToken: Option.fromNullishOr(options.apiToken) }),
    )
}
