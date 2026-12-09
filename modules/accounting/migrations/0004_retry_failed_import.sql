-- A failed import no longer blocks the same file. Once the cause is fixed
-- (a model setting, a password on the file), the organizer uploads it again.
-- Only a file being read or already read counts as imported in an event.
--
-- The index keeps the old constraint's name, so a duplicate still reads as
-- imports_sha256_unique.

ALTER TABLE accounting.imports DROP CONSTRAINT imports_sha256_unique;
CREATE UNIQUE INDEX imports_sha256_unique ON accounting.imports (ledger_id, sha256) WHERE status <> 'failed';
