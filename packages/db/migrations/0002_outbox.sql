-- The permission outbox (D31).
--
-- A command that changes permissions writes its tuple changes here, in its
-- own transaction. After commit, a drain sends unsent rows to OpenFGA in id
-- order and sets sent_at. OpenFGA writes are idempotent, so a row sent twice
-- (after a crash between the send and sent_at) does no harm.

CREATE TABLE authz_outbox (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Filled from the running command, so no tuple is queued outside a command.
  -- The command's log row must exist by commit.
  command_id uuid NOT NULL DEFAULT egre_command_id(),
  -- Arrays of OpenFGA tuple keys: { user, relation, object, condition? }.
  writes     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(writes) = 'array'),
  deletes    jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(deletes) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz NULL,
  CONSTRAINT authz_outbox_command_fk FOREIGN KEY (command_id) REFERENCES command_log (id)
    DEFERRABLE INITIALLY DEFERRED
);
-- The drain reads the unsent rows in id order.
CREATE INDEX authz_outbox_unsent ON authz_outbox (id) WHERE sent_at IS NULL;
CREATE INDEX authz_outbox_command ON authz_outbox (command_id);

-- The app queues rows and marks them sent. It cannot change what a row says
-- or delete it.
GRANT SELECT, INSERT ON authz_outbox TO egre_app;
GRANT UPDATE (sent_at) ON authz_outbox TO egre_app;
