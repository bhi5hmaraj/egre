-- People who sign in, and their personal tokens (D79).
--
-- Runs as the owner role, after 0001 to 0003, inside one transaction.
--
-- Egre keeps its own user ids. Every other table, and OpenFGA, refers to
-- them. Clerk proves who a person is; clerk_users links a Clerk user to an
-- Egre user. The edge writes these tables when a person signs in or makes a
-- token. That is not a command: like Better Auth's tables before (D30), they
-- are how a caller becomes an actor, before any command runs.
--
-- Guards that live here:
--   * every table only grows: no UPDATE, DELETE or TRUNCATE (D41). A token
--     is revoked by a row in personal_token_revocations, not by a change;
--   * one Egre user per email, compared without case;
--   * a personal token is stored only as the SHA-256 hash of its text (D52).

-- An Egre user. `id` is the id every other table and OpenFGA use. Users
-- copied from Better Auth keep their ids, so their memberships and roles
-- stay theirs. `email` is the verified primary address Clerk gave at the
-- first sign-in (TD46).
CREATE TABLE users (
  id         text PRIMARY KEY CHECK (id ~ '^[^:#*[:space:]]+$' AND octet_length(id) <= 507),
  email      text NOT NULL CHECK (btrim(email) <> ''),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

-- A Clerk user (its `sub`) and the Egre user it signs in as. A person whose
-- Clerk account is made again with the same verified email links to the
-- same Egre user, so a user may have more than one.
CREATE TABLE clerk_users (
  clerk_user_id text PRIMARY KEY CHECK (btrim(clerk_user_id) <> ''),
  user_id       text NOT NULL REFERENCES users (id),
  linked_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clerk_users_user ON clerk_users (user_id);

-- A personal token, for an agent acting for its user over MCP (D38, D52).
-- The token itself is shown once, when it is made.
CREATE TABLE personal_tokens (
  id         uuid PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users (id),
  name       text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX personal_tokens_user ON personal_tokens (user_id);

-- A revoked token. Once revoked, always revoked.
CREATE TABLE personal_token_revocations (
  token_id   uuid PRIMARY KEY REFERENCES personal_tokens (id),
  revoked_at timestamptz NOT NULL DEFAULT now()
);

SELECT egre_attach_insert_only('users', 'id', 'email', 'name');
SELECT egre_attach_insert_only('clerk_users', 'clerk_user_id', 'user_id');
SELECT egre_attach_insert_only('personal_tokens', 'id', 'user_id', 'name', 'token_hash');
SELECT egre_attach_insert_only('personal_token_revocations', 'token_id');

-- Better Auth's users (D30), when its tables are here, become Egre users
-- with the same ids. Its tables are left as they are (TD47). Its emails
-- were never verified (D77), so a person whose verified Clerk email matches
-- one of them takes that user over at first sign-in.
DO $$
BEGIN
  IF to_regclass('auth."user"') IS NOT NULL THEN
    EXECUTE $copy$
      INSERT INTO users (id, email, name, created_at)
      SELECT id, email, CASE WHEN btrim(name) = '' THEN email ELSE name END, "createdAt"
      FROM auth."user"
      WHERE id ~ '^[^:#*[:space:]]+$' AND btrim(email) <> ''
      ON CONFLICT DO NOTHING
    $copy$;
  END IF;
END
$$;
