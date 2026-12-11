-- 0008_bvr_staff_auth_v2.sql — Staff auth v2 (BD-64, owner-approved 2026-12-11, Rule 9). Depends on 0001-0007.
-- NOT frozen canon. Additive only: 2 new tables, 1 nullable column, 4 indexes, grants. Nothing existing changes.

-- A1 One-time codes for staff auth: the Admin WhatsApp OTP (login and step-up) and device pairing codes.
--    Only an HMAC of the code is stored (sub-key of OTP_ENC_KEY); the plaintext never reaches the DB (BD-64(3)).
--    attempts: wrong guesses on this challenge (5 burns it); sends: WhatsApp sends (<= 3 per challenge).
CREATE TABLE staff_auth_challenges (
  id            UUID PRIMARY KEY,
  staff_user_id UUID NOT NULL REFERENCES staff_users(id),
  kind          TEXT NOT NULL CHECK (kind IN ('ADMIN_OTP','ADMIN_STEP_UP','DEVICE_PAIRING')),
  code_hmac     TEXT NOT NULL CHECK (code_hmac ~ '^[0-9a-f]{64}$'),
  attempts      SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  sends         SMALLINT NOT NULL DEFAULT 0 CHECK (sends BETWEEN 0 AND 3),
  last_sent_at  TIMESTAMPTZ,
  expires_at    TIMESTAMPTZ NOT NULL,
  consumed_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
-- The 24 h OTP send budget and "a new pairing code voids the old one" look up by staff member, newest first.
CREATE INDEX idx_staff_challenges_staff ON staff_auth_challenges (staff_user_id, created_at DESC);
-- A device presents only its pairing code: at most one live pairing challenge per code.
CREATE UNIQUE INDEX uq_staff_challenges_live_pairing ON staff_auth_challenges (code_hmac)
  WHERE kind = 'DEVICE_PAIRING' AND consumed_at IS NULL;

-- A2 Admin break-glass recovery codes: 10 per set, single use, stored only as a keyed hash (BD-64(3)).
CREATE TABLE staff_recovery_codes (
  id            UUID PRIMARY KEY,
  staff_user_id UUID NOT NULL REFERENCES staff_users(id),
  code_hash     TEXT NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  used_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_staff_recovery_staff ON staff_recovery_codes (staff_user_id, used_at);

-- A3 Absolute session limit (BD-64(2)): when the rotation chain began. NULL on rows from before 0008, which count
--    from created_at. Copied unchanged on every rotation.
ALTER TABLE staff_refresh_tokens ADD COLUMN family_started_at TIMESTAMPTZ;

-- A4 app_runtime may DELETE both new tables: the nightly purge of old challenges (2.15) and replacing the recovery
--    set. SELECT/INSERT/UPDATE (and app_backup SELECT) come from the bootstrap's default privileges (OPS:L69-L73);
--    0006 made DELETE explicit-only.
GRANT DELETE ON staff_auth_challenges, staff_recovery_codes TO app_runtime;
