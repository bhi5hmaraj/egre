// Named retry policies for calls to OpenFGA (D57).
//
// D57 asks for one module of policies for the whole backend. No shared module
// exists yet, so the OpenFGA policies live here until one does.
import { Schedule } from "effect"

// Writes, as the outbox sends them (D31): exponential from 200 ms, jittered,
// for up to about a minute. After that the write dies and the job runner tries
// the job again later.
export const openFga = Schedule.max([
  Schedule.exponential("200 millis").pipe(Schedule.jittered),
  Schedule.during("1 minute"),
])

// Reads on the request path (check, list): a few quick retries. A person is
// waiting, so a long outage should fail fast and show an error.
export const openFgaRead = Schedule.max([
  Schedule.exponential("50 millis").pipe(Schedule.jittered),
  Schedule.recurs(3),
])

// Store and model set-up at startup and in tests.
export const openFgaSetup = Schedule.max([
  Schedule.exponential("100 millis").pipe(Schedule.jittered),
  Schedule.recurs(5),
])

// Time limits: one attempt, and every attempt together.
export const Timeouts = {
  read: { attempt: "2 seconds", total: "5 seconds" },
  write: { attempt: "5 seconds", total: "75 seconds" },
  setup: { attempt: "10 seconds", total: "60 seconds" },
} as const
