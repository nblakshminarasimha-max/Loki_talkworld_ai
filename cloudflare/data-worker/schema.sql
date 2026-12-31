-- TalkWorld data (Cloudflare D1). Run once on a new database; running it again changes nothing.
-- Passwords and recovery codes are stored only as scrypt hashes.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  recovery_salt TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 1,
  is_admin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);

-- the meeting history of a signed-in host (names of people who joined, and a summary if the host saved one)
CREATE TABLE IF NOT EXISTS meetings (
  owner TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  participants TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  PRIMARY KEY (owner, id)
);

CREATE TABLE IF NOT EXISTS invites (
  token TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  meeting_id TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  opened_at INTEGER,
  joined_at INTEGER,
  joined_name TEXT
);

-- meeting settings, so that a link still works after the server restarts (no chat, no record)
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  owner TEXT,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS meetings_by_owner ON meetings (owner, created_at);
CREATE INDEX IF NOT EXISTS invites_by_meeting ON invites (owner, meeting_id);
CREATE INDEX IF NOT EXISTS rooms_by_owner ON rooms (owner);
