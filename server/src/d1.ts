import type { GhostRow, NewScore, Scope, ScoreRow, Store } from './store.ts';

/**
 * 保存先の D1 版。D1 の型は使う部分だけをここで定義する（@cloudflare/workers-types を入れないため）。
 * テストでは Node の node:sqlite で同じ SQL を動かして確かめる（tests/server-d1.test.ts）。
 */
export interface D1Result<T> {
  results: T[];
}
export interface D1Prepared {
  bind(...values: unknown[]): D1Prepared;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<D1Result<T>>;
  run(): Promise<unknown>;
}
export interface D1Database {
  prepare(sql: string): D1Prepared;
  batch(stmts: D1Prepared[]): Promise<unknown[]>;
}


const COLS = 'SELECT id, animal, score, gates, level, created_at AS createdAt FROM scores';

export class D1Store implements Store {
  private db: D1Database;
  constructor(db: D1Database) {
    this.db = db;
  }

  private where(scope: Scope): { sql: string; args: unknown[] } {
    return scope.ver === null ? { sql: '1 = 1', args: [] } : { sql: 'ver = ?', args: [scope.ver] };
  }

  async top(scope: Scope, n: number): Promise<ScoreRow[]> {
    const w = this.where(scope);
    const stmt = this.db.prepare(`${COLS} WHERE ${w.sql} ORDER BY score DESC, created_at ASC, id ASC LIMIT ?`).bind(...w.args, n);
    return (await stmt.all<ScoreRow>()).results;
  }

  async countAbove(scope: Scope, score: number): Promise<number> {
    const w = this.where(scope);
    const r = await this.db.prepare(`SELECT COUNT(*) AS n FROM scores WHERE ${w.sql} AND score > ?`).bind(...w.args, score).first<{ n: number }>();
    return r?.n ?? 0;
  }

  async topForGhosts(scope: Scope, n: number): Promise<GhostRow[]> {
    const w = this.where(scope);
    const sql =
      'SELECT id, animal, score, gates, level, created_at AS createdAt, seed, log, rule_version AS ruleVersion, data_version AS dataVersion, course_version AS courseConfigVersion, ghost_ok AS ghostOk, ' +
      'ghost_profile AS profile, ghost_profile_version AS profileVersion ' +
      `FROM scores WHERE ${w.sql} ORDER BY score DESC, created_at ASC, id ASC LIMIT ?`;
    return (await this.db.prepare(sql).bind(...w.args, n).all<GhostRow>()).results;
  }

  async hasRun(runId: string): Promise<boolean> {
    const r = await this.db.prepare('SELECT 1 AS x FROM scores WHERE run_id = ?').bind(runId).first();
    return r !== null;
  }

  async insert(s: NewScore): Promise<number | null> {
    const r = await this.db
      .prepare(
        'INSERT INTO scores (run_id, ver, animal, score, gates, level, correct, max_combo, play_ms, seed, created_at, log, rule_version, data_version, course_version, ghost_ok, ghost_profile, ghost_profile_version) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id) DO NOTHING RETURNING id',
      )
      .bind(s.runId, s.ver, s.animal, s.score, s.gates, s.level, s.correct, s.maxCombo, s.playMs, s.seed, s.createdAt, s.log, s.ruleVersion, s.dataVersion, s.courseConfigVersion, s.ghostOk ? 1 : 0, s.profile, s.profileVersion)
      .first<{ id: number }>();
    return r?.id ?? null;
  }

  async saveProfile(id: number, profile: string | null, profileVersion: number): Promise<void> {
    await this.db.prepare('UPDATE scores SET ghost_profile = ?, ghost_profile_version = ? WHERE id = ?').bind(profile, profileVersion, id).run();
  }

  async purgeOld(before: number, keepTop: number, max: number): Promise<number> {
    // 版ごとに表と同じ順で番号をつけ、keepTop より下で before より古い行を、古い順に max 件まで消す
    const r = (await this.db
      .prepare(
        'DELETE FROM scores WHERE id IN (' +
          'SELECT id FROM (SELECT id, created_at, ROW_NUMBER() OVER (PARTITION BY ver ORDER BY score DESC, created_at ASC, id ASC) AS rn FROM scores) ' +
          'WHERE rn > ?1 AND created_at < ?2 ORDER BY created_at ASC, id ASC LIMIT ?3)',
      )
      .bind(keepTop, before, max)
      .run()) as { meta?: { changes?: number } } | null;
    return r?.meta?.changes ?? 0;
  }

  async hitRate(ipHash: string, now: number, since: number, purgeBefore: number): Promise<number> {
    const [, count] = (await this.db.batch([
      this.db.prepare('DELETE FROM rate WHERE at < ?').bind(purgeBefore),
      this.db.prepare('SELECT COUNT(*) AS n FROM rate WHERE ip_hash = ? AND at >= ?').bind(ipHash, since),
      this.db.prepare('INSERT INTO rate (ip_hash, at) VALUES (?, ?)').bind(ipHash, now),
    ])) as [unknown, D1Result<{ n: number }>, unknown];
    return count.results[0]?.n ?? 0;
  }
}
