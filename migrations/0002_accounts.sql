CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  recovery_hash TEXT NOT NULL UNIQUE
);
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
);
CREATE INDEX passkeys_account ON passkeys(account_id);
CREATE TABLE account_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX account_sessions_account ON account_sessions(account_id);
CREATE INDEX account_sessions_expiry ON account_sessions(expires);
CREATE TABLE account_challenges (
  token_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL,
  account_id TEXT NOT NULL,
  handle TEXT,
  proof_hash TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX account_challenges_expiry ON account_challenges(expires);
CREATE TABLE account_backups (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  ciphertext TEXT NOT NULL
);
CREATE TABLE invitation_details (
  trip_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY (trip_id, token_hash),
  FOREIGN KEY (trip_id, token_hash) REFERENCES invitations(trip_id, token_hash) ON DELETE CASCADE
);
