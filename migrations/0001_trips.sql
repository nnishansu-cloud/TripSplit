CREATE TABLE trips (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  document TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE members (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL,
  PRIMARY KEY (trip_id, key_hash)
);
CREATE TABLE invitations (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (trip_id, token_hash)
);
