-- AI import reads spreadsheets as well as PDFs (D80). Each import records
-- the kind of its file, as the upload found it from the file's first bytes,
-- name and media type: the import worker turns a spreadsheet into text
-- before the extractor reads it.
--
-- Additive: files imported before this migration are PDFs.

ALTER TABLE accounting.imports
  ADD COLUMN kind text NOT NULL DEFAULT 'pdf' CHECK (kind IN ('pdf', 'xlsx', 'xls', 'csv'));
-- New imports name their kind.
ALTER TABLE accounting.imports ALTER COLUMN kind DROP DEFAULT;

GRANT INSERT (kind) ON accounting.imports TO egre_app;
