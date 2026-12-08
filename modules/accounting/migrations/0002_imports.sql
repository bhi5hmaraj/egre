-- AI import (D9, D39): uploaded files, and the drafts made from their rows.
--
-- Guards that live here:
--   * an import belongs to a ledger and carries its space (D74);
--   * the same file (by SHA-256) is imported at most once into a ledger;
--   * a file is a non-empty PDF of at most 10 MiB (the app checks the type);
--   * an import's status is pending, ready or failed, and only a failed one
--     has an error;
--   * every import was uploaded by a successful draft command logged in its
--     transaction, through egre.command_id (D36, D38);
--   * every change to an import writes a row change, without the file's
--     bytes (D40);
--   * a draft made from an import names an import of its own ledger.

CREATE TABLE accounting.imports (
  id           uuid PRIMARY KEY,
  ledger_id    uuid NOT NULL,
  -- The ledger's space, from accounting.ledger_space().
  space_id     uuid NOT NULL,
  filename     text NOT NULL CHECK (btrim(filename) <> '' AND char_length(filename) <= 255),
  bytes        bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 10485760),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- The user who uploaded it. The extractor drafts for them (D39).
  uploaded_by  text NOT NULL CHECK (uploaded_by <> ''),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  error        text NULL CHECK (error IS NULL OR btrim(error) <> ''),
  -- Rows the extractor returned that did not decode.
  dropped_rows integer NOT NULL DEFAULT 0 CHECK (dropped_rows >= 0),
  command_id   uuid NOT NULL DEFAULT public.egre_command_id(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT imports_ledger_space_fk FOREIGN KEY (ledger_id, space_id) REFERENCES accounting.ledgers (id, space_id),
  CONSTRAINT imports_command_fk FOREIGN KEY (command_id) REFERENCES public.command_log (id)
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT imports_sha256_unique UNIQUE (ledger_id, sha256),
  CONSTRAINT imports_id_ledger_unique UNIQUE (id, ledger_id),
  CONSTRAINT imports_error_iff_failed CHECK ((status = 'failed') = (error IS NOT NULL))
);
-- The extractor polls for pending imports, oldest first.
CREATE INDEX imports_pending ON accounting.imports (created_at) WHERE status = 'pending';

CREATE TRIGGER imports_ledger_space BEFORE INSERT ON accounting.imports
  FOR EACH ROW EXECUTE FUNCTION accounting.ledger_space();

-- A draft may come from an import, as one of its rows, in the file's order.
ALTER TABLE accounting.drafts
  ADD COLUMN import_id uuid NULL,
  ADD COLUMN position integer NULL CHECK (position >= 0),
  ADD CONSTRAINT drafts_import_fk FOREIGN KEY (import_id, ledger_id) REFERENCES accounting.imports (id, ledger_id),
  ADD CONSTRAINT drafts_import_position CHECK ((import_id IS NULL) = (position IS NULL));
CREATE INDEX drafts_import ON accounting.drafts (import_id, position) WHERE import_id IS NOT NULL;

-- The core's guards (D40, D41, D76). The bytes stay out of row_changes. Audit
-- metadata is never granted: command_id and created_at come from their
-- defaults.
SELECT public.egre_attach_audit('accounting.imports', 'bytes');
SELECT public.egre_attach_command_check('accounting.imports', 'draft');
GRANT SELECT ON accounting.imports TO egre_app;
GRANT INSERT (id, ledger_id, filename, bytes, sha256, uploaded_by) ON accounting.imports TO egre_app;
GRANT UPDATE (status, error, dropped_rows) ON accounting.imports TO egre_app;
