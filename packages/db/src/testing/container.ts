// Adapter around Testcontainers (a promise library). It is the only file in
// packages/db that uses async code; PgTestServer wraps it with
// Effect.tryPromise (D60).
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql"

export const postgresImage = "postgres:17-alpine"

// A Postgres server for tests. The owner role is a superuser in the
// container; migrations run as it. Speed over durability: test data is
// thrown away.
export const startPostgres = (): Promise<StartedPostgreSqlContainer> =>
  new PostgreSqlContainer(postgresImage)
    .withUsername("egre_owner")
    .withPassword("egre_owner")
    .withDatabase("postgres")
    .withCommand(["postgres", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off", "-c", "max_connections=500"])
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .start()
