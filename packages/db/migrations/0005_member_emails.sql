-- Members by email (D81).
--
-- Runs as the owner role, after 0001 to 0004, inside one transaction.
--
-- Guards that live here:
--   * two members of one space never share an email, compared without
--     case. An organizer adds a person by email; a second record with the
--     same address would be linked to nobody, or to the wrong record.
--
-- A space with two members of the same email, in any case, stops this
-- migration. Give one of them another email, or none, and run it again.
CREATE UNIQUE INDEX members_email_unique ON members (space_id, lower(email)) WHERE email IS NOT NULL;

-- The unclaimed members with an email, by that email, for the link at
-- sign-in: one lookup when there is nothing to link (Members.linkable).
CREATE INDEX members_unclaimed_email ON members (lower(email)) WHERE user_id IS NULL;
