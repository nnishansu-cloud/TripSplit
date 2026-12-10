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

test('encrypted object accounting and cleanup preserve committed and pending receipts', async () => {
  const { cleanupObjects } = await import('../lib/object-storage.ts');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of ['0001_trips.sql', '0002_accounts.sql']) {
    db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  db.exec("INSERT INTO accounts VALUES ('legacy','legacy','Previous Account','previous-recovery')");
  db.exec("INSERT INTO account_backups VALUES ('legacy',7,12345,'legacy-ciphertext')");
  db.exec(readFileSync(new URL('../migrations/0003_record_backups.sql', import.meta.url), 'utf8'));
  assert.deepEqual(
    { ...db.prepare("SELECT revision,ciphertext FROM account_backups WHERE account_id='legacy'").get() },
    { revision: 7, ciphertext: 'legacy-ciphertext' }
  );
  const now = Date.now();
  db.exec(`
    INSERT INTO trips VALUES ('10000000-0000-0000-0000-000000000001','owner','{}',1);
    INSERT INTO accounts VALUES ('user','handle','Name','recovery');
    INSERT INTO backup_versions VALUES ('user',1,'operation',0);
    INSERT INTO stored_objects VALUES
      ('trip:10000000-0000-0000-0000-000000000001:owner','old-orphan','cipher',20,0),
      ('trip:10000000-0000-0000-0000-000000000001:owner','linked','cipher',30,0),
      ('account:user','retained','cipher',40,0),
      ('account:user','pending','cipher',50,${now});
    INSERT INTO trip_receipts VALUES ('10000000-0000-0000-0000-000000000001','expense','linked');
    INSERT INTO backup_records VALUES ('user',1,'settings','retained');
  `);
  assert.equal(db.prepare("SELECT bytes FROM storage_totals WHERE scope='*'").get()?.bytes, 140);
  const adapter = {
    prepare: (sql: string) => ({ bind: (value: number) => ({ run: async () => db.prepare(sql).run(value) }) })
  };
  await cleanupObjects(adapter as unknown as Parameters<typeof cleanupObjects>[0], now);
  assert.equal(db.prepare("SELECT bytes FROM storage_totals WHERE scope='*'").get()?.bytes, 120);
  assert.deepEqual(db.prepare('SELECT digest FROM stored_objects ORDER BY digest').all().map(row => row.digest), ['linked','pending','retained']);
  db.close();
});
