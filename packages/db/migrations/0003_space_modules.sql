-- Spaces turn modules on (D76).
--
-- Runs as the owner role, after 0001 and 0002, inside one transaction.
--
-- Guards that live here:
--   * a space lists the modules it has turned on, each at most once, and the
--     list only grows: turning a module off is not built (D41, D76);
--   * each row names the command that turned the module on, and that
--     command was logged, as a success with the admin effect, in the same
--     transaction (D36, D40);
--   * a command log row may name its parent: the command that ran it through
--     dispatch, in the same transaction (D76).

-- The modules a space has turned on, such as accounting. `module` is a
-- module's id, which also names its Postgres schema.
CREATE TABLE space_modules (
  space_id   uuid NOT NULL REFERENCES spaces (id),
  module     text NOT NULL CHECK (module ~ '^[a-z][a-z0-9-]{0,39}$'),
  -- Filled from the running command, so no module is turned on outside one.
  command_id uuid NOT NULL DEFAULT egre_command_id(),
  enabled_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT space_modules_once PRIMARY KEY (space_id, module),
  CONSTRAINT space_modules_command_fk FOREIGN KEY (command_id) REFERENCES command_log (id)
    DEFERRABLE INITIALLY DEFERRED
);

SELECT egre_attach_insert_only('space_modules', 'space_id', 'module');
SELECT egre_attach_command_check('space_modules', 'admin');

-- A nested command's parent (D76). Its log row is written after the nested
-- command's, when the parent's body has run, so the key is checked at
-- commit.
ALTER TABLE command_log ADD COLUMN parent_id uuid NULL;
ALTER TABLE command_log ADD CONSTRAINT command_log_parent_fk FOREIGN KEY (parent_id) REFERENCES command_log (id)
  DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX command_log_parent ON command_log (parent_id) WHERE parent_id IS NOT NULL;
GRANT INSERT (parent_id) ON command_log TO egre_app;
