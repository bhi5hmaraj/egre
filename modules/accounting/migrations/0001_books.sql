-- The accounting module's schema, first version (D75, D76).
--
-- Runs as the owner role, after the core's migrations, inside one
-- transaction. Every table lives in the schema `accounting`. The core's
-- tables are named with `public.`, so the boundary shows. Each table gets the
-- core's guards with the egre_attach_* functions (packages/db/migrations).
--
-- Guards that live here:
--   * a ledger belongs to one space, and a space has at most one ledger for
--     now (D74);
--   * a posting, a draft or a snapshot carries its ledger's space, and a
--     member it names is a member of that space (D74);
--   * the postings of an entry sum to zero, with at least two postings,
--     checked at commit by a deferred constraint trigger (D61);
--   * postings are written in the transaction of their entry, so a posted
--     entry never gains one (D3);
--   * a posting is at most 10^12 paise either way;
--   * a member or custody account posting names that member (D47);
--   * entries, postings and snapshots are insert-only for the app (D3, D41,
--     D43);
--   * entry numbers have no gaps and no repeats in a ledger: a trigger takes
--     each one from ledgers.next_seq, which the app cannot change, and checks
--     that the entry before it exists (D3, D56);
--   * a reversal has a reason, posts exactly its target's postings negated,
--     and an entry is reversed at most once (D40);
--   * every entry belongs to a successful post command logged in its
--     transaction, through egre.command_id (D36, D37, D38);
--   * every change to ledgers and drafts writes a row change (D40).

CREATE SCHEMA accounting;
GRANT USAGE ON SCHEMA accounting TO egre_app;

-- ---------------------------------------------------------------------------
-- Ledgers

-- The books of one space (D74).
CREATE TABLE accounting.ledgers (
  id         uuid PRIMARY KEY,
  space_id   uuid NOT NULL REFERENCES public.spaces (id),
  currency   text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  -- The number the next entry gets. Only accounting.entry_number() changes
  -- it, with UPDATE ... SET next_seq = next_seq + 1 RETURNING, which locks
  -- the row until commit, so numbers have no gaps (D3, D56).
  next_seq   integer NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One ledger per space for now. A space may later want a second one, such
  -- as a separate fund (docs/plans/core-and-modules.md, "Unproven").
  CONSTRAINT ledgers_space_unique UNIQUE (space_id),
  CONSTRAINT ledgers_id_space_unique UNIQUE (id, space_id)
);

-- Copies the ledger's space into a row that has ledger_id and space_id, so
-- that a foreign key to (member_id, space_id) in public.members holds a
-- member to the ledger's space (D74). Always the ledger's, whatever the
-- insert said: egre_app may not insert space_id. A foreign key to
-- (ledger_id, space_id) in accounting.ledgers checks it again.
CREATE FUNCTION accounting.ledger_space() RETURNS trigger
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
  SELECT space_id INTO NEW.space_id FROM ledgers WHERE id = NEW.ledger_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger % does not exist', NEW.ledger_id
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = TG_TABLE_NAME || '_ledger_space_fk';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------
-- The books

CREATE TABLE accounting.entries (
  id            uuid PRIMARY KEY,
  ledger_id     uuid NOT NULL,
  -- Set by accounting.entry_number() when the insert leaves it out.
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
  command_id    uuid NOT NULL DEFAULT public.egre_command_id(),
  self_approved boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- The transaction that wrote the entry. The app cannot set it.
  txid          bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT entries_ledger_fk FOREIGN KEY (ledger_id) REFERENCES accounting.ledgers (id),
  CONSTRAINT entries_seq_unique UNIQUE (ledger_id, seq),
  CONSTRAINT entries_id_ledger_unique UNIQUE (id, ledger_id),
  CONSTRAINT entries_command_fk FOREIGN KEY (command_id) REFERENCES public.command_log (id)
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT entries_reversal_has_reason CHECK (reverses_id IS NULL OR reason IS NOT NULL),
  CONSTRAINT entries_reversal_kind CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  CONSTRAINT entries_reversal_not_self CHECK (reverses_id <> id),
  -- A reversal reverses an entry of its own ledger.
  CONSTRAINT entries_reverses_fk FOREIGN KEY (reverses_id, ledger_id) REFERENCES accounting.entries (id, ledger_id)
);
-- An entry is reversed at most once.
CREATE UNIQUE INDEX entries_reversed_once ON accounting.entries (reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX entries_command ON accounting.entries (command_id);

-- Numbers a new entry (D3, D56). Takes the ledger's next number, which locks
-- the ledger's row until commit, so concurrent entries queue here and a
-- rollback gives the number back. An insert may name its number, as long as
-- it is that one: a number above it would leave a gap, and one below it is a
-- repeat that entries_seq_unique refuses. The entry before it must exist.
-- SECURITY DEFINER, because the app cannot change next_seq.
CREATE FUNCTION accounting.entry_number() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = accounting, pg_temp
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
REVOKE ALL ON FUNCTION accounting.entry_number() FROM PUBLIC;

CREATE TRIGGER entries_number BEFORE INSERT ON accounting.entries
  FOR EACH ROW EXECUTE FUNCTION accounting.entry_number();

CREATE TABLE accounting.postings (
  entry_id  uuid NOT NULL,
  ledger_id uuid NOT NULL,
  position  smallint NOT NULL CHECK (position >= 0),
  account   text NOT NULL
            CHECK (account ~ '^(Assets|Liabilities|Income|Expenses|Equity)(:[A-Za-z0-9][A-Za-z0-9-]*)+$'),
  -- Paise (D26), at most 10^12 either way, as maxPostingPaise in @egre/accounting.
  amount    bigint NOT NULL CONSTRAINT postings_amount_bound CHECK (amount BETWEEN -1000000000000 AND 1000000000000),
  -- A member or custody account names its member, and no other account does.
  member_id uuid NULL,
  -- The ledger's space, from accounting.ledger_space().
  space_id  uuid NOT NULL,
  PRIMARY KEY (entry_id, position),
  CONSTRAINT postings_member_account CHECK (
    CASE WHEN account ~ '^Assets:(Members|Custody):'
      THEN account ~ '^Assets:(Members|Custody):[^:]+$' AND member_id IS NOT NULL
      ELSE member_id IS NULL
    END
  ),
  CONSTRAINT postings_entry_fk FOREIGN KEY (entry_id, ledger_id) REFERENCES accounting.entries (id, ledger_id),
  CONSTRAINT postings_ledger_space_fk FOREIGN KEY (ledger_id, space_id) REFERENCES accounting.ledgers (id, space_id),
  -- The member is a member of the ledger's space (D74).
  CONSTRAINT postings_member_fk FOREIGN KEY (member_id, space_id) REFERENCES public.members (id, space_id)
);
CREATE INDEX postings_ledger_account ON accounting.postings (ledger_id, account);
CREATE INDEX postings_ledger_member ON accounting.postings (ledger_id, member_id) WHERE member_id IS NOT NULL;

-- Named so that it fires before postings_member, which needs the space.
CREATE TRIGGER postings_ledger_space BEFORE INSERT ON accounting.postings
  FOR EACH ROW EXECUTE FUNCTION accounting.ledger_space();

-- The handle in Assets:Members:<handle> or Assets:Custody:<handle> is the
-- posting member's handle (D47). Handles never change (the app has no
-- UPDATE on them), so checking at insert is enough. A member of another
-- space is left to postings_member_fk.
CREATE FUNCTION accounting.posting_member() RETURNS trigger
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
DECLARE
  member_handle text;
BEGIN
  IF NEW.member_id IS NOT NULL THEN
    SELECT handle INTO member_handle FROM public.members WHERE id = NEW.member_id AND space_id = NEW.space_id;
    IF FOUND AND split_part(NEW.account, ':', 3) <> member_handle THEN
      RAISE EXCEPTION 'a posting on % names member %, whose handle is %', NEW.account, NEW.member_id, member_handle
        USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_member_account';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER postings_member BEFORE INSERT ON accounting.postings
  FOR EACH ROW EXECUTE FUNCTION accounting.posting_member();

-- Checks one entry: at least two postings, summing to zero (D61).
CREATE FUNCTION accounting.check_entry_balanced(p_entry_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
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

CREATE FUNCTION accounting.entry_balanced() RETURNS trigger
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'entries' THEN
    PERFORM check_entry_balanced(NEW.id);
  ELSE
    PERFORM check_entry_balanced(NEW.entry_id);
  END IF;
  RETURN NULL;
END
$$;

-- On entries too, so that an entry with no postings is caught.
CREATE CONSTRAINT TRIGGER entries_balanced
  AFTER INSERT ON accounting.entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION accounting.entry_balanced();

CREATE CONSTRAINT TRIGGER postings_balanced
  AFTER INSERT ON accounting.postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION accounting.entry_balanced();

-- A posting is written in the transaction that wrote its entry, so a posted
-- entry never gains a posting, even a balanced pair (D3). entries.txid comes
-- only from its default. Checked at commit, after postings_balanced (deferred
-- triggers on one row fire in name order).
CREATE FUNCTION accounting.posting_with_entry() RETURNS trigger
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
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
  AFTER INSERT ON accounting.postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION accounting.posting_with_entry();

-- A reversal posts exactly the postings of the entry it reverses, negated,
-- in the same positions (D3, D40). Otherwise an entry could count as
-- reversed while its money stays in the balances. Checked at commit, when
-- the reversal's postings are all written.
CREATE FUNCTION accounting.check_reversal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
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
  AFTER INSERT ON accounting.entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.reverses_id IS NOT NULL) EXECUTE FUNCTION accounting.check_reversal();

-- ---------------------------------------------------------------------------
-- Drafts and snapshots

-- Money waiting for a person to approve it (D9, D39). Never part of a balance.
CREATE TABLE accounting.drafts (
  id           uuid PRIMARY KEY,
  ledger_id    uuid NOT NULL,
  -- The ledger's space, from accounting.ledger_space().
  space_id     uuid NOT NULL,
  submitted_by jsonb NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decided_by   jsonb NULL,
  decided_at   timestamptz NULL,
  entry_id     uuid NULL,
  -- For StaleVersion: an update says which version it read.
  version      integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drafts_ledger_space_fk FOREIGN KEY (ledger_id, space_id) REFERENCES accounting.ledgers (id, space_id),
  CONSTRAINT drafts_entry_fk FOREIGN KEY (entry_id, ledger_id) REFERENCES accounting.entries (id, ledger_id),
  CONSTRAINT drafts_decided CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT drafts_approved_entry CHECK ((status = 'approved') = (entry_id IS NOT NULL))
);
CREATE INDEX drafts_ledger ON accounting.drafts (ledger_id, status);

CREATE TRIGGER drafts_ledger_space BEFORE INSERT ON accounting.drafts
  FOR EACH ROW EXECUTE FUNCTION accounting.ledger_space();

-- Shared statements, frozen when shared (D43).
CREATE TABLE accounting.snapshots (
  id               uuid PRIMARY KEY,
  ledger_id        uuid NOT NULL,
  -- The ledger's space, from accounting.ledger_space().
  space_id         uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('statement', 'reconciliation')),
  viewer           text NOT NULL,
  viewer_member_id uuid NULL,
  last_seq         integer NOT NULL CHECK (last_seq >= 0),
  data             jsonb NOT NULL,
  command_id       uuid NULL DEFAULT public.egre_command_id(),
  shared_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT snapshots_ledger_space_fk FOREIGN KEY (ledger_id, space_id) REFERENCES accounting.ledgers (id, space_id),
  CONSTRAINT snapshots_viewer_fk FOREIGN KEY (viewer_member_id, space_id) REFERENCES public.members (id, space_id)
);
CREATE INDEX snapshots_ledger ON accounting.snapshots (ledger_id, shared_at);

CREATE TRIGGER snapshots_ledger_space BEFORE INSERT ON accounting.snapshots
  FOR EACH ROW EXECUTE FUNCTION accounting.ledger_space();

-- ---------------------------------------------------------------------------
-- The core's guards (D40, D41, D76)
--
-- Audit metadata is never granted: entries.command_id, created_at and txid,
-- snapshots.command_id and shared_at come from their defaults (D36, D40).

SELECT public.egre_attach_insert_only('accounting.entries', 'id', 'ledger_id', 'seq', 'date', 'kind', 'payee',
  'memo', 'reverses_id', 'reason', 'source', 'source_ref', 'self_approved');
-- Only a post command writes entries (D37, D55). Fires after the
-- entries_command_fk trigger ("RI_..." sorts first), so a command with no
-- log row at all is reported as that foreign key.
SELECT public.egre_attach_command_check('accounting.entries', 'post');

SELECT public.egre_attach_insert_only('accounting.postings', 'entry_id', 'ledger_id', 'position', 'account',
  'amount', 'member_id');

SELECT public.egre_attach_insert_only('accounting.snapshots', 'id', 'ledger_id', 'kind', 'viewer',
  'viewer_member_id', 'last_seq', 'data');
SELECT public.egre_attach_command_check('accounting.snapshots');

-- Not next_seq: only accounting.entry_number() moves it (D3).
SELECT public.egre_attach_audit('accounting.ledgers', 'next_seq');
GRANT SELECT ON accounting.ledgers TO egre_app;
GRANT INSERT (id, space_id, currency, status) ON accounting.ledgers TO egre_app;
GRANT UPDATE (status) ON accounting.ledgers TO egre_app;

SELECT public.egre_attach_audit('accounting.drafts');
GRANT SELECT, INSERT, DELETE ON accounting.drafts TO egre_app;
GRANT UPDATE (payload, status, decided_by, decided_at, entry_id, version) ON accounting.drafts TO egre_app;
