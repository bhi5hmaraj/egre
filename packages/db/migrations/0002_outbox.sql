-- The permission outbox (D31).
--
-- A command that changes permissions writes its tuple changes here, in its
-- own transaction. After commit, a drain sends unsent rows to OpenFGA in id
-- order and sets sent_at. OpenFGA writes are idempotent, so a row sent twice
-- (after a crash between the send and sent_at) does no harm. A row that
-- OpenFGA refuses for what it says gets failed_at and the error as well, and
-- is never sent again, so it cannot hold back the rows after it.

CREATE TABLE authz_outbox (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Filled from the running command, so no tuple is queued outside a command.
  -- The app cannot set it (see the grants), and authz_outbox_command checks
  -- at commit that the command was logged in this transaction (D36).
  command_id uuid NOT NULL DEFAULT egre_command_id(),
  -- Arrays of OpenFGA tuple keys: { user, relation, object, condition? }.
  writes     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(writes) = 'array'),
  deletes    jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(deletes) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz NULL,
  failed_at  timestamptz NULL,
  error      jsonb NULL,
  CONSTRAINT authz_outbox_failed CHECK ((failed_at IS NULL) = (error IS NULL) AND (failed_at IS NULL OR sent_at IS NOT NULL)),
  CONSTRAINT authz_outbox_command_fk FOREIGN KEY (command_id) REFERENCES command_log (id)
    DEFERRABLE INITIALLY DEFERRED
);
-- The drain reads the unsent rows in id order.
CREATE INDEX authz_outbox_unsent ON authz_outbox (id) WHERE sent_at IS NULL;
CREATE INDEX authz_outbox_command ON authz_outbox (command_id);

-- A row names a successful draft, post or admin command whose log row was
-- written in the same transaction, as for entries and row changes. So the app
-- cannot queue a tuple outside a command, or file one under an earlier
-- command (D36, D38).
CREATE CONSTRAINT TRIGGER authz_outbox_command
  AFTER INSERT ON authz_outbox
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION egre_check_command('draft', 'post', 'admin');

-- The app queues rows and marks them sent. It cannot name the command, change
-- what a row says, or delete it.
GRANT SELECT ON authz_outbox TO egre_app;
GRANT INSERT (writes, deletes) ON authz_outbox TO egre_app;
GRANT UPDATE (sent_at, failed_at, error) ON authz_outbox TO egre_app;
