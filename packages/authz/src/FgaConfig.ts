import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect"

// Where OpenFGA is, and which store and model Egre uses.
export class FgaConfig extends Context.Service<
  FgaConfig,
  {
    // Such as http://openfga.railway.internal:8080
    readonly apiUrl: string
    // The preshared key, when OpenFGA requires one (D28).
    readonly apiToken: Option.Option<Redacted.Redacted>
    // When absent, the layer uses the store named "egre", and creates it if
    // there is none, so a fresh OpenFGA needs no step by hand.
    readonly storeId: Option.Option<string>
    // When absent, the layer writes the model of fga.mod to the store at startup,
    // unless the latest model there is already the same, and uses that.
    readonly modelId: Option.Option<string>
  }
>()("egre/authz/FgaConfig") {
  static readonly layer = Layer.effect(
    FgaConfig,
    Effect.gen(function* () {
      return FgaConfig.of({
        apiUrl: yield* Config.schema(Schema.NonEmptyString, "FGA_API_URL"),
        apiToken: yield* Config.option(Config.Redacted("FGA_API_TOKEN")),
        storeId: yield* Config.option(Config.schema(Schema.NonEmptyString, "FGA_STORE_ID")),
        modelId: yield* Config.option(Config.schema(Schema.NonEmptyString, "FGA_MODEL_ID")),
      })
    }),
  )
}
