// Adapter around Testcontainers (a promise library). It is the only file in
// packages/db that uses async code; PgTestServer wraps it with
// Effect.tryPromise (D60).
//
// One Postgres container serves a whole test run. Vitest runs test files in
// several worker processes, so the first worker to arrive starts the
// container and writes its address to a state file; the others read it. A
// lock directory makes this safe. The run is identified by the Vitest main
// process: the parent of a forked worker, or the process itself for worker
// threads.
//
// Cleanup is Ryuk's job. Every worker joins the shared Ryuk session, and Ryuk
// removes the container a few seconds after the last worker exits.

import { PostgreSqlContainer } from "@testcontainers/postgresql"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { isMainThread } from "node:worker_threads"
import { getContainerRuntimeClient, getReaper } from "testcontainers"

export const postgresImage = "postgres:17-alpine"

export interface PgServerInfo {
  readonly containerId: string
  readonly host: string
  readonly port: number
  // The owner role: a superuser in the container. Migrations run as it.
  readonly ownerUser: string
  readonly ownerPassword: string
}

const runId = (): string => process.env.EGRE_TEST_RUN_ID ?? String(isMainThread ? process.ppid : process.pid)

const stateDir = Path.join(Os.tmpdir(), "egre-test-pg")
const statePath = (run: string) => Path.join(stateDir, `run-${run}.json`)
const lockPath = (run: string) => Path.join(stateDir, `run-${run}.lock`)

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Removes the state files of runs whose Vitest process has exited.
const removeStaleState = () => {
  for (const file of Fs.readdirSync(stateDir)) {
    const match = /^run-(\d+)\.json$/.exec(file)
    if (match !== null && !processAlive(Number(match[1]))) {
      Fs.rmSync(Path.join(stateDir, file), { force: true })
    }
  }
}

// A lock directory, created atomically. A lock left by a dead process is
// taken over.
export const acquireRunLock = async (timeoutMs = 180_000): Promise<() => void> => {
  Fs.mkdirSync(stateDir, { recursive: true })
  removeStaleState()
  const lock = lockPath(runId())
  const owner = Path.join(lock, "pid")
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      Fs.mkdirSync(lock)
      Fs.writeFileSync(owner, String(process.pid))
      return () => Fs.rmSync(lock, { recursive: true, force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const pid = Number(Fs.existsSync(owner) ? Fs.readFileSync(owner, "utf8") : NaN)
      if (Number.isInteger(pid) && !processAlive(pid)) {
        Fs.rmSync(lock, { recursive: true, force: true })
        continue
      }
      if (Date.now() > deadline) throw new Error(`Timed out waiting for the test database lock ${lock}`)
      await sleep(100)
    }
  }
}

const readState = (run: string): PgServerInfo | undefined => {
  try {
    return JSON.parse(Fs.readFileSync(statePath(run), "utf8")) as PgServerInfo
  } catch {
    return undefined
  }
}

const isRunning = async (containerId: string): Promise<boolean> => {
  const client = await getContainerRuntimeClient()
  try {
    const info = await client.container.inspect(client.container.getById(containerId))
    return info.State.Running
  } catch {
    return false
  }
}

// Returns this run's Postgres container, starting it if needed. Call it with
// the run lock held. `fresh` is true when the container was started now.
export const ensureRunContainer = async (): Promise<{ readonly info: PgServerInfo; readonly fresh: boolean }> => {
  const client = await getContainerRuntimeClient()
  // Join the shared Ryuk session, so the container lives while this process does.
  await getReaper(client)
  const run = runId()
  const existing = readState(run)
  if (existing !== undefined && (await isRunning(existing.containerId))) {
    return { info: existing, fresh: false }
  }
  const started = await new PostgreSqlContainer(postgresImage)
    .withUsername("egre_owner")
    .withPassword("egre_owner")
    .withDatabase("postgres")
    .withLabels({ "egre.test-run": run })
    // Speed over durability: test data is thrown away.
    .withCommand(["postgres", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off", "-c", "max_connections=500"])
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .start()
  const info: PgServerInfo = {
    containerId: started.getId(),
    host: started.getHost(),
    port: started.getPort(),
    ownerUser: started.getUsername(),
    ownerPassword: started.getPassword(),
  }
  Fs.writeFileSync(statePath(run), JSON.stringify(info))
  return { info, fresh: true }
}
