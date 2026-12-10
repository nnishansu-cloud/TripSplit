import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

test('the V2 migration preserves a populated V1 database and supports old invite writes', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  const migration = (name: string) => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8');
  db.exec(migration('0001_trips.sql'));
  db.exec(`
    INSERT INTO trips VALUES ('trip','owner','{"existing":true}',7);
    INSERT INTO members VALUES ('trip','member');
    INSERT INTO invitations VALUES ('trip','invite',999999);
  `);
  const contents = ['trips', 'members', 'invitations'].map(table => db.prepare(`SELECT * FROM ${table}`).all());
  db.exec(migration('0002_accounts.sql'));
  assert.deepEqual(['trips', 'members', 'invitations'].map(table => db.prepare(`SELECT * FROM ${table}`).all()), contents);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.exec("INSERT INTO invitations VALUES ('trip','old-client-invite',999999)");
  db.exec("INSERT INTO invitation_details VALUES ('trip','old-client-invite','Guest')");
  db.exec("DELETE FROM invitations WHERE trip_id='trip' AND token_hash='old-client-invite'");
  assert.equal(db.prepare('SELECT * FROM invitation_details').get(), undefined);
  db.close();
});
