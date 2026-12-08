-- Egre schema, first version.
--
-- Runs as the owner role, inside one transaction. The app connects as
-- egre_app, which gets only the grants at the end of this file (D41).
--
-- Guards that live here:
--   * the postings of an entry sum to zero, with at least two postings,
--     checked at commit by a deferred constraint trigger (D61);
--   * postings are written in the transaction of their entry, so a posted
--     entry never gains one (D3);
--   * a member or custody account posting names that member (D47);
--   * entries, postings, snapshots, command_log and row_changes are
--     insert-only for the app (D3, D41, D43);
--   * entry numbers have no gaps and no repeats in a ledger: a trigger
--     takes each one from ledgers.next_seq, which the app cannot change, and
--     checks that the entry before it exists (D3, D56);
--   * a reversal has a reason, posts exactly its target's postings negated,
--     and an entry is reversed at most once (D40);
--   * every entry belongs to a command, through egre.command_id (D36, D38);
--   * every change to a mutable table writes a row_changes row (D40);
--   * the audit metadata comes from the database: the app cannot set
--     recorded_at, created_at or txid, and an entry, row change or snapshot
--     names a command only if that command's log row was written in the
--     same transaction (D36, D40, D41).

-- The app's role. Roles are global to the cluster, so it may exist already.
-- Its password is set outside migrations.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'egre_app') THEN
    CREATE ROLE egre_app LOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO egre_app;

-- The command that is running, as set by Db.withCommand with
-- set_config('egre.command_id', ..., true). NULL outside a command.
CREATE FUNCTION egre_command_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('egre.command_id', true), '')::uuid $$;

-- ---------------------------------------------------------------------------
-- Ledgers, members and invites

CREATE TABLE ledgers (
  id         uuid PRIMARY KEY,
  org_id     uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('event', 'group')),
  slug       text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  currency   text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  settings   jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The number the next entry gets. Only egre_entry_number() changes it, with
  -- UPDATE ... SET next_seq = next_seq + 1 RETURNING, which locks the row
  -- until commit, so numbers have no gaps (D3, D56).
  next_seq   integer NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledgers_slug_unique UNIQUE (org_id, slug)
);

-- A person's place in one ledger (D47). user_id is set when an invite is
-- claimed.
CREATE TABLE members (
  id           uuid PRIMARY KEY,
  ledger_id    uuid NOT NULL REFERENCES ledgers (id),
  -- "others" is reserved: a participant's view sums everyone else into
  -- Assets:Members:others.
  handle       text NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9-]{0,39}$' AND handle <> 'others'),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  email        text NULL,
  phone        text NULL,
  user_id      text NULL CHECK (user_id <> ''),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT members_handle_unique UNIQUE (ledger_id, handle),
  CONSTRAINT members_id_ledger_unique UNIQUE (id, ledger_id)
);
-- One member record per user in each ledger (D50).
CREATE UNIQUE INDEX members_user_unique ON members (ledger_id, user_id) WHERE user_id IS NOT NULL;

-- Invite links (D48). Only the SHA-256 hash of the token is stored.
CREATE TABLE invites (
  id                uuid PRIMARY KEY,
  ledger_id         uuid NOT NULL REFERENCES ledgers (id),
  kind              text NOT NULL CHECK (kind IN ('member', 'admin', 'open')),
  member_id         uuid NULL,
  email             text NULL,
  token_hash        bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz NULL,
  claimed_at        timestamptz NULL,
  claimed_by        text NULL,
  claimed_member_id uuid NULL,
  CONSTRAINT invites_token_hash_unique UNIQUE (token_hash),
  CONSTRAINT invites_member_fk FOREIGN KEY (member_id, ledger_id) REFERENCES members (id, ledger_id),
  CONSTRAINT invites_claimed_member_fk FOREIGN KEY (claimed_member_id, ledger_id) REFERENCES members (id, ledger_id),
  CONSTRAINT invites_member_kind CHECK (kind <> 'member' OR member_id IS NOT NULL),
  CONSTRAINT invites_admin_kind CHECK (kind <> 'admin' OR email IS NOT NULL),
  -- An open link is used by many people, so it is never marked claimed.
  CONSTRAINT invites_open_unclaimed CHECK (kind <> 'open' OR claimed_at IS NULL),
  CONSTRAINT invites_claim_complete CHECK ((claimed_at IS NULL) = (claimed_by IS NULL))
);
CREATE INDEX invites_ledger ON invites (ledger_id);

-- ---------------------------------------------------------------------------
-- The audit trail (D40)

-- One text key per actor, for idempotency keys (D32): a client's key is
-- unique only for the actor who sent it. A UserId holds no ":", so an agent's
-- key splits at its last ":" and two actors never share a key.
CREATE FUNCTION egre_actor_key(actor jsonb) RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE actor ->> '_tag'
    WHEN 'user' THEN 'user:' || (actor ->> 'userId')
    WHEN 'agent' THEN 'agent:' || (actor ->> 'agentId') || ':' || (actor ->> 'onBehalfOf')
    WHEN 'system' THEN 'system:' || (actor ->> 'job')
  END
$$;

-- One row for each write command (D36, D38, D50, D51, D58).
CREATE TABLE command_log (
  id              uuid PRIMARY KEY,
  name            text NOT NULL CHECK (name <> ''),
  ledger_id       uuid NULL,
  actor           jsonb NOT NULL CHECK (actor ? '_tag'),
  actor_kind      text GENERATED ALWAYS AS (actor ->> '_tag') STORED,
  actor_key       text GENERATED ALWAYS AS (egre_actor_key(actor)) STORED
                  CONSTRAINT command_log_actor_key CHECK (actor_key IS NOT NULL),
  roles           text[] NOT NULL DEFAULT '{}',
  input           jsonb NOT NULL,
  effects         text[] NOT NULL
                  CHECK (effects <@ ARRAY['read', 'draft', 'post', 'admin', 'external', 'spend']::text[]),
  status          text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  result          jsonb NULL,
  error           jsonb NULL,
  self_approved   boolean NOT NULL DEFAULT false,
  request_id      text NULL,
  -- 1 to 255 printable ASCII characters, as the IdempotencyKey brand says.
  idempotency_key text NULL CHECK (idempotency_key ~ '^[\x20-\x7E]{1,255}$'),
  trace_id        text NULL,
  started_at      timestamptz NOT NULL,
  finished_at     timestamptz NOT NULL,
  duration_ms     double precision GENERATED ALWAYS AS (extract(epoch FROM finished_at - started_at) * 1000) STORED,
  txid            bigint NOT NULL DEFAULT txid_current(),
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT command_log_error_iff_failed CHECK ((status = 'failed') = (error IS NOT NULL)),
  CONSTRAINT command_log_timings CHECK (finished_at >= started_at),
  -- Invariant 7 (D39): agents draft, people post. A refused attempt may be
  -- logged as failed; a succeeded agent command never posts or administers.
  CONSTRAINT command_log_agents_draft CHECK (
    status <> 'succeeded' OR actor_kind IS DISTINCT FROM 'agent' OR NOT (effects && ARRAY['post', 'admin']::text[])
  )
);
CREATE INDEX command_log_ledger ON command_log (ledger_id, recorded_at);
-- A key is used by at most one successful command of each actor (D32).
-- Failed attempts may repeat it.
CREATE UNIQUE INDEX command_log_idempotency_unique ON command_log (actor_key, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status = 'succeeded';

-- What exactly changed, written by egre_row_change() (D40).
CREATE TABLE row_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name text NOT NULL,
  row_id     text NOT NULL,
  ledger_id  uuid NULL,
  op         text NOT NULL CHECK (op IN ('INSERT', 'UPDATE', 'DELETE')),
  old_row    jsonb NULL,
  new_row    jsonb NULL,
  command_id uuid NULL,
  txid       bigint NOT NULL DEFAULT txid_current(),
  db_user    text NOT NULL DEFAULT session_user,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX row_changes_command ON row_changes (command_id);
CREATE INDEX row_changes_ledger ON row_changes (ledger_id, id);
CREATE INDEX row_changes_row ON row_changes (table_name, row_id, id);

-- Checked at commit for a row that names a command: the command's log row
-- was written in this transaction, the command succeeded, and its effects
-- include one of the trigger's arguments (none: any effects). So the app
-- cannot file a write under an earlier command, or under a command it never
-- logged (D36, D38, D40).
CREATE FUNCTION egre_check_command() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  needs text[] := coalesce(TG_ARGV::text[], '{}');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM command_log c
    WHERE c.id = NEW.command_id AND c.txid = txid_current() AND c.status = 'succeeded'
      AND (cardinality(needs) = 0 OR c.effects && needs)
  ) THEN
    RAISE EXCEPTION 'a row of % names command %, but no successful command with that id and effects % was logged in this transaction',
      TG_TABLE_NAME, NEW.command_id, needs
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END
$$;

-- A change outside any command has no command id, and stands out.
CREATE CONSTRAINT TRIGGER row_changes_command
  AFTER INSERT ON row_changes
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.command_id IS NOT NULL)
  EXECUTE FUNCTION egre_check_command('draft', 'post', 'admin');

-- ---------------------------------------------------------------------------
-- The books

CREATE TABLE entries (
  id            uuid PRIMARY KEY,
  ledger_id     uuid NOT NULL,
  -- Set by egre_entry_number() when the insert leaves it out.
  seq           integer NOT NULL CHECK (seq >= 1),
  date          date NOT NULL,
  kind          text NOT NULL CHECK (kind IN (
                  'spend', 'split', 'spend+split', 'charge', 'payment', 'contribution',
                  'donation', 'reimbursement', 'handover', 'settlement', 'reversal')),
  payee         text NOT NULL CHECK (btrim(payee) <> ''),
  memo          text NOT NULL DEFAULT '',
  reverses_id   uuid NULL,
  reason        text NULL CHECK (reason IS NULL OR btrim(reason) <> ''),
  source        text NOT NULL CHECK (source IN ('manual', 'spreadsheet', 'bank_import', 'close', 'agent_draft')),
  source_ref    text NULL,
  -- Filled from the running command. NOT NULL, so no entry is written
  -- outside a command (D36), and the command's log row must exist by commit.
  command_id    uuid NOT NULL DEFAULT egre_command_id(),
  self_approved boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- The transaction that wrote the entry. The app cannot set it.
  txid          bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT entries_ledger_fk FOREIGN KEY (ledger_id) REFERENCES ledgers (id),
  CONSTRAINT entries_seq_unique UNIQUE (ledger_id, seq),
  CONSTRAINT entries_id_ledger_unique UNIQUE (id, ledger_id),
  CONSTRAINT entries_command_fk FOREIGN KEY (command_id) REFERENCES command_log (id)
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT entries_reversal_has_reason CHECK (reverses_id IS NULL OR reason IS NOT NULL),
  CONSTRAINT entries_reversal_kind CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  CONSTRAINT entries_reversal_not_self CHECK (reverses_id <> id),
  -- A reversal reverses an entry of its own ledger.
  CONSTRAINT entries_reverses_fk FOREIGN KEY (reverses_id, ledger_id) REFERENCES entries (id, ledger_id)
);
-- An entry is reversed at most once.
CREATE UNIQUE INDEX entries_reversed_once ON entries (reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX entries_command ON entries (command_id);

-- Only a post command writes entries (D37, D55). Fires after the
-- entries_command_fk trigger ("RI_..." sorts first), so a command with no
-- log row at all is reported as that foreign key.
CREATE CONSTRAINT TRIGGER entries_command
  AFTER INSERT ON entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION egre_check_command('post');

-- Numbers a new entry (D3, D56). Takes the ledger's next number, which locks
-- the ledger's row until commit, so concurrent entries queue here and a
-- rollback gives the number back. An insert may name its number, as long as
-- it is that one: a number above it would leave a gap, and one below it is a
-- repeat that entries_seq_unique refuses. The entry before it must exist.
-- SECURITY DEFINER, because the app cannot change next_seq.
CREATE FUNCTION egre_entry_number() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  taken         integer;
  ledger_status text;
BEGIN
  UPDATE ledgers SET next_seq = next_seq + 1 WHERE id = NEW.ledger_id
    RETURNING next_seq - 1, status INTO taken, ledger_status;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger % does not exist', NEW.ledger_id
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'entries_ledger_fk';
  END IF;
  IF ledger_status <> 'open' THEN
    RAISE EXCEPTION 'ledger % is closed and takes no entries', NEW.ledger_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entries_ledger_open';
  END IF;
  NEW.seq := coalesce(NEW.seq, taken);
  IF NEW.seq > taken
     OR (NEW.seq > 1 AND NOT EXISTS (SELECT 1 FROM entries WHERE ledger_id = NEW.ledger_id AND seq = NEW.seq - 1)) THEN
    RAISE EXCEPTION 'entry number % would leave a gap in ledger %: the next number is %', NEW.seq, NEW.ledger_id, taken
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entries_seq_gapless';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION egre_entry_number() FROM PUBLIC;

CREATE TRIGGER entries_number BEFORE INSERT ON entries
  FOR EACH ROW EXECUTE FUNCTION egre_entry_number();

CREATE TABLE postings (
  entry_id  uuid NOT NULL,
  ledger_id uuid NOT NULL,
  position  smallint NOT NULL CHECK (position >= 0),
  account   text NOT NULL
            CHECK (account ~ '^(Assets|Liabilities|Income|Expenses|Equity)(:[A-Za-z0-9][A-Za-z0-9-]*)+$'),
  -- Paise (D26), at most 10^12 either way, as maxPostingPaise in @egre/accounting.
  amount    bigint NOT NULL CONSTRAINT postings_amount_bound CHECK (amount BETWEEN -1000000000000 AND 1000000000000),
  -- A member or custody account names its member, and no other account does.
  member_id uuid NULL,
  PRIMARY KEY (entry_id, position),
  CONSTRAINT postings_member_account CHECK (
    CASE WHEN account ~ '^Assets:(Members|Custody):'
      THEN account ~ '^Assets:(Members|Custody):[^:]+$' AND member_id IS NOT NULL
      ELSE member_id IS NULL
    END
  ),
  CONSTRAINT postings_entry_fk FOREIGN KEY (entry_id, ledger_id) REFERENCES entries (id, ledger_id),
  CONSTRAINT postings_member_fk FOREIGN KEY (member_id, ledger_id) REFERENCES members (id, ledger_id)
);
CREATE INDEX postings_ledger_account ON postings (ledger_id, account);
CREATE INDEX postings_ledger_member ON postings (ledger_id, member_id) WHERE member_id IS NOT NULL;

-- The handle in Assets:Members:<handle> or Assets:Custody:<handle> is the
-- posting member's handle (D47). Handles never change (the app has no
-- UPDATE on them), so checking at insert is enough. A member of another
-- ledger is left to postings_member_fk.
CREATE FUNCTION egre_posting_member() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  member_handle text;
BEGIN
  IF NEW.member_id IS NOT NULL THEN
    SELECT handle INTO member_handle FROM members WHERE id = NEW.member_id AND ledger_id = NEW.ledger_id;
    IF FOUND AND split_part(NEW.account, ':', 3) <> member_handle THEN
      RAISE EXCEPTION 'a posting on % names member %, whose handle is %', NEW.account, NEW.member_id, member_handle
        USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_member_account';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER postings_member BEFORE INSERT ON postings
  FOR EACH ROW EXECUTE FUNCTION egre_posting_member();

-- Checks one entry: at least two postings, summing to zero (D61).
CREATE FUNCTION egre_check_entry_balanced(p_entry_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  n   integer;
  total numeric;
BEGIN
  -- The entry may have been rolled back to a savepoint since the trigger was queued.
  IF NOT EXISTS (SELECT 1 FROM entries WHERE id = p_entry_id) THEN
    RETURN;
  END IF;
  SELECT count(*), coalesce(sum(amount), 0) INTO n, total FROM postings WHERE entry_id = p_entry_id;
  IF n < 2 THEN
    RAISE EXCEPTION 'entry % has % posting(s); an entry needs at least 2', p_entry_id, n
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entry_balanced';
  END IF;
  IF total <> 0 THEN
    RAISE EXCEPTION 'entry % is unbalanced: its postings sum to %', p_entry_id, total
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entry_balanced';
  END IF;
END
$$;

CREATE FUNCTION egre_entry_balanced_trigger() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'entries' THEN
    PERFORM egre_check_entry_balanced(NEW.id);
  ELSE
    PERFORM egre_check_entry_balanced(NEW.entry_id);
  END IF;
  RETURN NULL;
END
$$;

-- On entries too, so that an entry with no postings is caught.
CREATE CONSTRAINT TRIGGER entries_balanced
  AFTER INSERT ON entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION egre_entry_balanced_trigger();

CREATE CONSTRAINT TRIGGER postings_balanced
  AFTER INSERT ON postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION egre_entry_balanced_trigger();

-- A posting is written in the transaction that wrote its entry, so a posted
-- entry never gains a posting, even a balanced pair (D3). entries.txid comes
-- only from its default. Checked at commit, after postings_balanced (deferred
-- triggers on one row fire in name order).
CREATE FUNCTION egre_posting_with_entry() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM entries WHERE id = NEW.entry_id AND txid = txid_current()) THEN
    RAISE EXCEPTION 'entry % was posted in an earlier transaction; its postings cannot change', NEW.entry_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_with_entry';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER postings_with_entry
  AFTER INSERT ON postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION egre_posting_with_entry();

-- A reversal posts exactly the postings of the entry it reverses, negated,
-- in the same positions (D3, D40). Otherwise an entry could count as
-- reversed while its money stays in the balances. Checked at commit, when
-- the reversal's postings are all written.
CREATE FUNCTION egre_check_reversal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (SELECT position, account, amount, member_id FROM postings WHERE entry_id = NEW.id) r
    FULL JOIN (SELECT position, account, amount, member_id FROM postings WHERE entry_id = NEW.reverses_id) t
      ON r.position = t.position
    WHERE r.position IS NULL OR t.position IS NULL
       OR r.account <> t.account OR r.member_id IS DISTINCT FROM t.member_id OR r.amount <> -t.amount
  ) THEN
    RAISE EXCEPTION 'entry % does not post the postings of entry % negated', NEW.id, NEW.reverses_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entries_reversal_negates';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER entries_reversal_negates
  AFTER INSERT ON entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.reverses_id IS NOT NULL) EXECUTE FUNCTION egre_check_reversal();

-- ---------------------------------------------------------------------------
-- Drafts and snapshots

-- Money waiting for a person to approve it (D9, D39). Never part of a balance.
CREATE TABLE drafts (
  id           uuid PRIMARY KEY,
  ledger_id    uuid NOT NULL REFERENCES ledgers (id),
  submitted_by jsonb NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decided_by   jsonb NULL,
  decided_at   timestamptz NULL,
  entry_id     uuid NULL,
  -- For StaleVersion: an update says which version it read.
  version      integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drafts_entry_fk FOREIGN KEY (entry_id, ledger_id) REFERENCES entries (id, ledger_id),
  CONSTRAINT drafts_decided CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT drafts_approved_entry CHECK ((status = 'approved') = (entry_id IS NOT NULL))
);
CREATE INDEX drafts_ledger ON drafts (ledger_id, status);

-- Shared statements, frozen when shared (D43).
CREATE TABLE snapshots (
  id               uuid PRIMARY KEY,
  ledger_id        uuid NOT NULL REFERENCES ledgers (id),
  kind             text NOT NULL CHECK (kind IN ('statement', 'reconciliation')),
  viewer           text NOT NULL,
  viewer_member_id uuid NULL,
  last_seq         integer NOT NULL CHECK (last_seq >= 0),
  data             jsonb NOT NULL,
  command_id       uuid NULL DEFAULT egre_command_id(),
  shared_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snapshots_viewer_fk FOREIGN KEY (viewer_member_id, ledger_id) REFERENCES members (id, ledger_id)
);
CREATE INDEX snapshots_ledger ON snapshots (ledger_id, shared_at);

CREATE CONSTRAINT TRIGGER snapshots_command
  AFTER INSERT ON snapshots
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.command_id IS NOT NULL)
  EXECUTE FUNCTION egre_check_command();

-- ---------------------------------------------------------------------------
-- Insert-only tables refuse UPDATE, DELETE and TRUNCATE even for the owner.
-- The app role also lacks the privileges (see the grants below). A real
-- repair by the owner disables the trigger explicitly, which is visible.

CREATE FUNCTION egre_insert_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the table is insert-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER entries_insert_only BEFORE UPDATE OR DELETE ON entries
  FOR EACH ROW EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER entries_no_truncate BEFORE TRUNCATE ON entries
  FOR EACH STATEMENT EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER postings_insert_only BEFORE UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER postings_no_truncate BEFORE TRUNCATE ON postings
  FOR EACH STATEMENT EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER command_log_insert_only BEFORE UPDATE OR DELETE ON command_log
  FOR EACH ROW EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER command_log_no_truncate BEFORE TRUNCATE ON command_log
  FOR EACH STATEMENT EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER row_changes_insert_only BEFORE UPDATE OR DELETE ON row_changes
  FOR EACH ROW EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER row_changes_no_truncate BEFORE TRUNCATE ON row_changes
  FOR EACH STATEMENT EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER snapshots_insert_only BEFORE UPDATE OR DELETE ON snapshots
  FOR EACH ROW EXECUTE FUNCTION egre_insert_only();
CREATE TRIGGER snapshots_no_truncate BEFORE TRUNCATE ON snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION egre_insert_only();

-- ---------------------------------------------------------------------------
-- Row changes (D40)
--
-- One generic trigger. Its arguments name columns to leave out of the JSON:
-- secrets such as invites.token_hash, and bookkeeping such as
-- ledgers.next_seq. An UPDATE that changes only left-out columns writes no
-- row. SECURITY DEFINER, so the app needs no privilege on row_changes beyond
-- SELECT and cannot write rows of its own.

CREATE FUNCTION egre_row_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  left_out text[] := coalesce(TG_ARGV::text[], '{}');
  old_j    jsonb;
  new_j    jsonb;
  any_j    jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_j := to_jsonb(OLD) - left_out; END IF;
  IF TG_OP <> 'DELETE' THEN new_j := to_jsonb(NEW) - left_out; END IF;
  IF TG_OP = 'UPDATE' AND old_j = new_j THEN
    RETURN NULL;
  END IF;
  any_j := coalesce(new_j, old_j);
  INSERT INTO row_changes (table_name, row_id, ledger_id, op, old_row, new_row, command_id)
  VALUES (
    TG_TABLE_NAME,
    any_j ->> 'id',
    CASE WHEN TG_TABLE_NAME = 'ledgers' THEN any_j ->> 'id' ELSE any_j ->> 'ledger_id' END::uuid,
    TG_OP,
    old_j,
    new_j,
    egre_command_id()
  );
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION egre_row_change() FROM PUBLIC;

CREATE TRIGGER ledgers_row_changes AFTER INSERT OR UPDATE OR DELETE ON ledgers
  FOR EACH ROW EXECUTE FUNCTION egre_row_change('next_seq');
CREATE TRIGGER members_row_changes AFTER INSERT OR UPDATE OR DELETE ON members
  FOR EACH ROW EXECUTE FUNCTION egre_row_change();
CREATE TRIGGER invites_row_changes AFTER INSERT OR UPDATE OR DELETE ON invites
  FOR EACH ROW EXECUTE FUNCTION egre_row_change('token_hash');
CREATE TRIGGER drafts_row_changes AFTER INSERT OR UPDATE OR DELETE ON drafts
  FOR EACH ROW EXECUTE FUNCTION egre_row_change();

-- ---------------------------------------------------------------------------
-- Grants for the app role (D41). Nothing else is granted.

-- Audit metadata is never granted: command_log.recorded_at and txid,
-- entries.command_id, created_at and txid, snapshots.command_id and
-- shared_at come from their defaults (D36, D40).
GRANT SELECT, INSERT ON postings TO egre_app;
GRANT SELECT ON command_log TO egre_app;
GRANT INSERT (id, name, ledger_id, actor, roles, input, effects, status, result, error, self_approved,
              request_id, idempotency_key, trace_id, started_at, finished_at)
  ON command_log TO egre_app;
GRANT SELECT ON snapshots TO egre_app;
GRANT INSERT (id, ledger_id, kind, viewer, viewer_member_id, last_seq, data) ON snapshots TO egre_app;
GRANT SELECT ON entries TO egre_app;
GRANT INSERT (id, ledger_id, seq, date, kind, payee, memo, reverses_id, reason, source, source_ref, self_approved)
  ON entries TO egre_app;
GRANT SELECT ON row_changes TO egre_app;

-- Not next_seq: only egre_entry_number() moves it (D3).
GRANT SELECT ON ledgers TO egre_app;
GRANT INSERT (id, org_id, kind, slug, name, currency, status, settings) ON ledgers TO egre_app;
GRANT UPDATE (name, status, settings) ON ledgers TO egre_app;

GRANT SELECT, INSERT, DELETE ON members TO egre_app;
GRANT UPDATE (display_name, email, phone, user_id) ON members TO egre_app;

GRANT SELECT, INSERT ON invites TO egre_app;
GRANT UPDATE (revoked_at, claimed_at, claimed_by, claimed_member_id) ON invites TO egre_app;

GRANT SELECT, INSERT, DELETE ON drafts TO egre_app;
GRANT UPDATE (payload, status, decided_by, decided_at, entry_id, version) ON drafts TO egre_app;
