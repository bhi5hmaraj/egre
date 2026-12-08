-- Egre's core schema, first version.
--
-- Runs as the owner role, inside one transaction. The app connects as
-- egre_app, which gets only the grants in this file and in the modules'
-- migrations (D41). The core's tables live in the public schema. A module's
-- tables live in a schema named after the module, and its migrations run
-- after these (D76): see "Attaching the core's guards" below.
--
-- Guards that live here:
--   * a space owns its members and invites, and an invite names a member of
--     its own space (D74);
--   * command_log and row_changes are insert-only for the app (D41);
--   * every change to a mutable table writes a row_changes row (D40);
--   * the audit metadata comes from the database: the app cannot set
--     recorded_at, created_at or txid, and a row change names a command only
--     if that command's log row was written in the same transaction (D36,
--     D40, D41);
--   * a succeeded agent command never posts or administers (D39).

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
-- Spaces, members and invites (D74)

-- An event or a group. It owns its members, the people roles and invites.
-- A module hangs its own records on a space, such as accounting's ledger.
CREATE TABLE spaces (
  id         uuid PRIMARY KEY,
  org_id     uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('event', 'group')),
  slug       text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  settings   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT spaces_slug_unique UNIQUE (org_id, slug)
);

-- A person's place in one space (D47, D74). user_id is set when an invite
-- is claimed. A module's table that names a member names its space too, with
-- a foreign key to (id, space_id), so the member is one of that space's.
CREATE TABLE members (
  id           uuid PRIMARY KEY,
  space_id     uuid NOT NULL REFERENCES spaces (id),
  -- "others" is reserved: a participant's view sums everyone else into
  -- Assets:Members:others.
  handle       text NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9-]{0,39}$' AND handle <> 'others'),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  email        text NULL,
  phone        text NULL,
  user_id      text NULL CHECK (user_id <> ''),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT members_handle_unique UNIQUE (space_id, handle),
  CONSTRAINT members_id_space_unique UNIQUE (id, space_id)
);
-- One member record per user in each space (D50).
CREATE UNIQUE INDEX members_user_unique ON members (space_id, user_id) WHERE user_id IS NOT NULL;

-- Invite links (D48). Only the SHA-256 hash of the token is stored.
CREATE TABLE invites (
  id                uuid PRIMARY KEY,
  space_id          uuid NOT NULL REFERENCES spaces (id),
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
  CONSTRAINT invites_member_fk FOREIGN KEY (member_id, space_id) REFERENCES members (id, space_id),
  CONSTRAINT invites_claimed_member_fk FOREIGN KEY (claimed_member_id, space_id) REFERENCES members (id, space_id),
  CONSTRAINT invites_member_kind CHECK (kind <> 'member' OR member_id IS NOT NULL),
  CONSTRAINT invites_admin_kind CHECK (kind <> 'admin' OR email IS NOT NULL),
  -- An open link is used by many people, so it is never marked claimed.
  CONSTRAINT invites_open_unclaimed CHECK (kind <> 'open' OR claimed_at IS NULL),
  CONSTRAINT invites_claim_complete CHECK ((claimed_at IS NULL) = (claimed_by IS NULL))
);
CREATE INDEX invites_space ON invites (space_id);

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
  -- The module the command belongs to, such as accounting; NULL for the
  -- core's commands (D76).
  module          text NULL CHECK (module <> ''),
  -- The space the command touched, when it touched one.
  space_id        uuid NULL,
  -- S4 bridge, until S5 names a command's scope: the ledger, for the core's
  -- commands that still take one and for accounting's.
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
CREATE INDEX command_log_space ON command_log (space_id, recorded_at);
CREATE INDEX command_log_ledger ON command_log (ledger_id, recorded_at);
-- A key is used by at most one successful command of each actor (D32).
-- Failed attempts may repeat it.
CREATE UNIQUE INDEX command_log_idempotency_unique ON command_log (actor_key, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND status = 'succeeded';

-- What exactly changed, written by egre_row_change() (D40). table_name is
-- the bare name for a core table and <schema>.<name> for a module's table,
-- such as accounting.drafts. space_id is the row's space: the row's own id
-- for spaces, its space_id column for any other table that has one.
CREATE TABLE row_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name text NOT NULL,
  row_id     text NOT NULL,
  space_id   uuid NULL,
  op         text NOT NULL CHECK (op IN ('INSERT', 'UPDATE', 'DELETE')),
  old_row    jsonb NULL,
  new_row    jsonb NULL,
  command_id uuid NULL,
  txid       bigint NOT NULL DEFAULT txid_current(),
  db_user    text NOT NULL DEFAULT session_user,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX row_changes_command ON row_changes (command_id);
CREATE INDEX row_changes_space ON row_changes (space_id, id);
CREATE INDEX row_changes_row ON row_changes (table_name, row_id, id);

-- ---------------------------------------------------------------------------
-- The reusable guards
--
-- Trigger functions that any table may use, the core's and every module's.
-- Attach them with the egre_attach_* functions below, not by hand.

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

-- Insert-only tables refuse UPDATE, DELETE and TRUNCATE even for the owner.
-- The app role also lacks the privileges. A real repair by the owner
-- disables the trigger explicitly, which is visible.
CREATE FUNCTION egre_insert_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the table is insert-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;

-- Row changes (D40). Its arguments name columns to leave out of the JSON:
-- secrets such as invites.token_hash, and bookkeeping such as
-- accounting.ledgers.next_seq. An UPDATE that changes only left-out columns
-- writes no row. SECURITY DEFINER, so the app needs no privilege on
-- row_changes beyond SELECT and cannot write rows of its own.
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
  INSERT INTO row_changes (table_name, row_id, space_id, op, old_row, new_row, command_id)
  VALUES (
    CASE WHEN TG_TABLE_SCHEMA = 'public' THEN TG_TABLE_NAME ELSE TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME END,
    any_j ->> 'id',
    CASE WHEN TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME = 'spaces' THEN any_j ->> 'id'
      ELSE any_j ->> 'space_id' END::uuid,
    TG_OP,
    old_j,
    new_j,
    egre_command_id()
  );
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION egre_row_change() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Attaching the core's guards (D41, D76)
--
-- The core's migrations and every module's attach the guards to their
-- tables with these functions, so that the audit trail and the insert-only
-- rule hold in every schema the same way. Each table of a module's schema
-- gets one of the first two:
--
--   -- A table the app may change: every change writes a row change.
--   SELECT egre_attach_audit('accounting.drafts');
--   SELECT egre_attach_audit('accounting.ledgers', 'next_seq');   -- columns left out
--
--   -- A table that only grows: no UPDATE, DELETE or TRUNCATE, even for the
--   -- owner. egre_app may SELECT it and INSERT the named columns, no others.
--   SELECT egre_attach_insert_only('accounting.entries', 'id', 'ledger_id', ...);
--
-- and a table with a command_id column also gets the command check:
--
--   -- At commit, the row's command was logged in this transaction, as a
--   -- success, with one of these effects (none: any).
--   SELECT egre_attach_command_check('accounting.entries', 'post');
--
-- The triggers are named <table>_row_changes, <table>_insert_only,
-- <table>_no_truncate and <table>_command. spec/guards/modules.test.ts fails
-- on a table of a module's schema with neither of the first two.

CREATE FUNCTION egre_attach_audit(target regclass, VARIADIC left_out text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION public.egre_row_change(%s)',
    (SELECT relname FROM pg_class WHERE oid = target) || '_row_changes',
    target,
    (SELECT coalesce(string_agg(quote_literal(c), ', '), '') FROM unnest(left_out) c)
  );
END
$$;

CREATE FUNCTION egre_attach_insert_only(target regclass, VARIADIC insertable text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  rel text := (SELECT relname FROM pg_class WHERE oid = target);
BEGIN
  EXECUTE format(
    'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION public.egre_insert_only()',
    rel || '_insert_only', target);
  EXECUTE format(
    'CREATE TRIGGER %I BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION public.egre_insert_only()',
    rel || '_no_truncate', target);
  EXECUTE format('GRANT SELECT ON %s TO egre_app', target);
  IF cardinality(insertable) > 0 THEN
    EXECUTE format('GRANT INSERT (%s) ON %s TO egre_app',
      (SELECT string_agg(quote_ident(c), ', ') FROM unnest(insertable) c), target);
  END IF;
END
$$;

CREATE FUNCTION egre_attach_command_check(target regclass, VARIADIC needs text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  EXECUTE format(
    'CREATE CONSTRAINT TRIGGER %I AFTER INSERT ON %s DEFERRABLE INITIALLY DEFERRED FOR EACH ROW '
      'WHEN (NEW.command_id IS NOT NULL) EXECUTE FUNCTION public.egre_check_command(%s)',
    (SELECT relname FROM pg_class WHERE oid = target) || '_command',
    target,
    (SELECT coalesce(string_agg(quote_literal(c), ', '), '') FROM unnest(needs) c)
  );
END
$$;

REVOKE ALL ON FUNCTION egre_attach_audit(regclass, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION egre_attach_insert_only(regclass, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION egre_attach_command_check(regclass, text[]) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The core's guards on the core's tables

-- The audit trail only grows. Audit metadata is never granted: recorded_at
-- and txid come from their defaults (D36, D40). row_changes is written only
-- by egre_row_change().
SELECT egre_attach_insert_only('command_log', 'id', 'name', 'module', 'space_id', 'ledger_id', 'actor', 'roles',
  'input', 'effects', 'status', 'result', 'error', 'self_approved', 'request_id', 'idempotency_key', 'trace_id',
  'started_at', 'finished_at');
SELECT egre_attach_insert_only('row_changes');

-- A change outside any command has no command id, and stands out.
SELECT egre_attach_command_check('row_changes', 'draft', 'post', 'admin');

SELECT egre_attach_audit('spaces');
SELECT egre_attach_audit('members');
SELECT egre_attach_audit('invites', 'token_hash');

-- ---------------------------------------------------------------------------
-- Grants for the app role on the mutable tables (D41). Nothing else is
-- granted.

GRANT SELECT ON spaces TO egre_app;
GRANT INSERT (id, org_id, kind, slug, name, status, settings) ON spaces TO egre_app;
GRANT UPDATE (name, status, settings) ON spaces TO egre_app;

GRANT SELECT, INSERT, DELETE ON members TO egre_app;
GRANT UPDATE (display_name, email, phone, user_id) ON members TO egre_app;

GRANT SELECT, INSERT ON invites TO egre_app;
GRANT UPDATE (revoked_at, claimed_at, claimed_by, claimed_member_id) ON invites TO egre_app;
