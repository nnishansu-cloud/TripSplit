CREATE TABLE storage_totals (
  scope TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL CHECK (bytes >= 0)
);
CREATE TABLE stored_objects (
  scope TEXT NOT NULL,
  digest TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  touched INTEGER NOT NULL,
  PRIMARY KEY (scope, digest)
);
CREATE INDEX stored_objects_age ON stored_objects(touched);
CREATE TRIGGER stored_objects_insert AFTER INSERT ON stored_objects BEGIN
  INSERT INTO storage_totals VALUES (NEW.scope, NEW.bytes)
    ON CONFLICT(scope) DO UPDATE SET bytes=bytes+NEW.bytes;
  INSERT INTO storage_totals VALUES ('*', NEW.bytes)
    ON CONFLICT(scope) DO UPDATE SET bytes=bytes+NEW.bytes;
END;
CREATE TRIGGER stored_objects_delete AFTER DELETE ON stored_objects BEGIN
  UPDATE storage_totals SET bytes=bytes-OLD.bytes WHERE scope IN (OLD.scope, '*');
END;

CREATE TABLE backup_versions (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  operation TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (account_id, revision),
  UNIQUE (account_id, operation)
);
CREATE TABLE backup_records (
  account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  record_key TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (account_id, revision, record_key),
  FOREIGN KEY (account_id, revision) REFERENCES backup_versions(account_id, revision) ON DELETE CASCADE
);
CREATE INDEX backup_records_objects ON backup_records(account_id,digest);
CREATE TABLE trip_receipts (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  expense_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (trip_id,expense_id)
);
CREATE INDEX trip_receipts_objects ON trip_receipts(trip_id,digest);
CREATE TABLE trip_uploads (
  trip_id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX trip_uploads_expiry ON trip_uploads(expires);
CREATE TABLE trip_receipt_mutations (
  trip_id TEXT PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  mutation TEXT NOT NULL
);
