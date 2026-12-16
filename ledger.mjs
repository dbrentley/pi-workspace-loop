// A compact checkpoint for dispatch, plus a redacted append-only transition history.
// Stage events on the state so failed writes can be retried with their original CAS.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, realpathSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const hash = (x) => createHash('sha256').update(x).digest('hex');
export function record(s, kind, data = {}) {
  // Call sites supply IDs/digests only. Never copy model output or tool arguments.
  (s.events ??= []).push({ kind, iteration: s.i, at: Date.now(), data });
}

export function store(cwd, base = join(homedir(), '.local/state/pi-loop')) {
  const dir = join(base, hash(realpathSync(cwd)));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'checkpoint.sqlite'),
    db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS loop_event(
      seq INTEGER PRIMARY KEY, run_id TEXT NOT NULL, rev INTEGER NOT NULL,
      iteration INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS loop_event_run ON loop_event(run_id,seq);`);
  const load = db.prepare('SELECT rev,data FROM run WHERE id=1');
  const append = db.prepare('INSERT INTO loop_event(run_id,rev,iteration,at,kind,data) VALUES(?,?,?,?,?,?)');
  return {
    file,
    close: () => db.close(),
    get() {
      const row = load.get();
      return row ? { ...JSON.parse(row.data), rev: row.rev } : null;
    },
    previousReview(id) {
      return db
        .prepare(
          `SELECT run_id,iteration FROM loop_event AS e WHERE kind='complete'
        AND seq < (SELECT min(seq) FROM loop_event WHERE run_id=?)
        AND EXISTS (SELECT 1 FROM loop_event d WHERE d.run_id=e.run_id AND d.iteration=e.iteration AND d.kind='dispatch' AND json_extract(d.data,'$.stage')='review') ORDER BY seq DESC LIMIT 1`,
        )
        .get(id);
    },
    history(id, limit = 30) {
      return db
        .prepare(
          'SELECT seq,rev,iteration,at,kind,data FROM loop_event WHERE run_id=? ORDER BY seq DESC LIMIT ?',
        )
        .all(id, limit)
        .reverse()
        .map((e) => ({ ...e, data: JSON.parse(e.data) }));
    },
    put(s) {
      const { rev = 0, events = [], ...state } = s;
      const data = JSON.stringify(state);
      db.exec('BEGIN IMMEDIATE');
      try {
        const q = rev
          ? db.prepare('UPDATE run SET rev=rev+1,data=? WHERE id=1 AND rev=?').run(data, rev)
          : db.prepare('INSERT OR IGNORE INTO run VALUES(1,1,?)').run(data);
        if (q.changes !== 1) throw Error('Checkpoint changed in another window; inspect /loop status.');
        for (const e of events) append.run(s.id, rev + 1, e.iteration, e.at, e.kind, JSON.stringify(e.data));
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      delete s.events;
      s.rev = rev + 1;
      return s;
    },
  };
}
