// Every named retry policy of the backend (D57). Retry only errors that can
// succeed on a second try, and never a domain error.
import { Schedule } from "effect"

// SerializationError and DeadlockError: the whole transaction runs again,
// never one statement. Exponential from 20 ms, jittered, at most 5 retries.
export const transientDb = Schedule.exponential("20 millis").pipe(Schedule.jittered, Schedule.upTo({ times: 5 }))

// Calls to OpenFGA, by kind: the retry schedule, the time limit of one
// attempt, and the time limit of every attempt together (D56).
export const openFga = {
  // Reads on the request path (check, list): a few quick retries. A person
  // is waiting, so a long outage should fail fast and show an error.
  read: {
    schedule: Schedule.max([Schedule.exponential("50 millis").pipe(Schedule.jittered), Schedule.recurs(3)]),
    attempt: "2 seconds",
    total: "5 seconds",
  },
  // Writes, as the outbox sends them (D31): exponential from 200 ms,
  // jittered, for up to about a minute. After that the write dies and the
  // job runner tries the job again later.
  write: {
    schedule: Schedule.max([Schedule.exponential("200 millis").pipe(Schedule.jittered), Schedule.during("1 minute")]),
    attempt: "5 seconds",
    total: "75 seconds",
  },
  // Store and model set-up at startup and in tests.
  setup: {
    schedule: Schedule.max([Schedule.exponential("100 millis").pipe(Schedule.jittered), Schedule.recurs(5)]),
    attempt: "10 seconds",
    total: "60 seconds",
  },
} as const
