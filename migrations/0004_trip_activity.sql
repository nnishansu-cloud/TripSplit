CREATE TABLE trip_member_labels (
  trip_id TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (trip_id, key_hash),
  FOREIGN KEY (trip_id, key_hash) REFERENCES members(trip_id, key_hash) ON DELETE CASCADE
);

CREATE TABLE trip_activity (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  actor_hash TEXT NOT NULL,
  actor TEXT NOT NULL,
  title TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  receipt INTEGER NOT NULL,
  PRIMARY KEY (trip_id, revision)
);
