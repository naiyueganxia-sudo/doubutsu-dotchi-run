import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { RANKING_LIMITS } from '../src/net/rankingConfig.ts';
import { RANKING_VERSION } from '../src/net/rankingTarget.ts';
import { ANIMAL_IDS } from '../src/render/animals.ts';
import { D1Store, type D1Database, type D1Prepared } from '../server/src/d1.ts';
import { purgeExpired } from '../server/src/handler.ts';
import worker from '../server/src/index.ts';
import { MemoryStore, type NewScore, type Store } from '../server/src/store.ts';

/**
 * 本番の保存先（D1Store）の SQL を、Node の node:sqlite（SQLite）で動かして確かめる。
 * 表は server/migrations/ を番号の順に当てて作る（本番の `wrangler d1 migrations apply` と同じ順）。
 * D1 と SQLite の違い（D1 は SQLite の上に作られている）までは確かめられない。
 */

const DAY = 24 * 60 * 60 * 1000;

/** D1 の使う部分だけを node:sqlite でまねる */
function sqliteD1(db: DatabaseSync): D1Database {
  const make = (st: StatementSync, args: unknown[] = []): D1Prepared & { exec(): unknown } => {
    const a = () => args as (string | number | null)[];
    const self = {
      bind: (...v: unknown[]) => make(st, v),
      first: async <T>() => (st.get(...a()) as T | undefined) ?? null,
      all: async <T>() => ({ results: st.all(...a()) as T[] }),
      run: async () => ({ meta: { changes: Number(st.run(...a()).changes) } }),
      exec: () => (st.columns().length > 0 ? { results: st.all(...a()) } : { meta: { changes: Number(st.run(...a()).changes) } }),
    };
    return self;
  };
  return {
    prepare: (sql: string) => make(db.prepare(sql)),
    batch: async (stmts: D1Prepared[]) => stmts.map((s) => (s as D1Prepared & { exec(): unknown }).exec()),
  };
}

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../server/migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  return db;
}

let n = 0;
function row(over: Partial<NewScore>): NewScore {
  n++;
  return {
    runId: `run${n}`,
    ver: RANKING_VERSION,
    animal: ANIMAL_IDS[n % ANIMAL_IDS.length]!,
    score: 100,
    gates: 3,
    level: 0,
    correct: 3,
    maxCombo: 3,
    playMs: 9000,
    seed: n,
    createdAt: 0,
    log: '0,1',
    ghostOk: true,
    ruleVersion: 3,
    dataVersion: 3,
    courseConfigVersion: 4,
    profile: null,
    profileVersion: null,
    ...over,
  };
}

let db: DatabaseSync;
let d1: D1Store;
beforeEach(() => {
  db = freshDb();
  d1 = new D1Store(sqliteD1(db));
});

describe('D1Store の SQL（node:sqlite、migrations 0001〜を順に当てた表）', () => {
  it('登録・表・順位・ゴーストの候補・傾向の書き直し・連続投稿の数え方', async () => {
    const a = await d1.insert(row({ score: 300, createdAt: 2, profile: '{"version":2}', profileVersion: 2 }));
    const b = await d1.insert(row({ score: 500, createdAt: 1, ghostOk: false }));
    const c = await d1.insert(row({ score: 300, createdAt: 1, ver: 'r0-d0-c0' }));
    expect(await d1.insert(row({ runId: 'run1' }))).toBeNull(); // run_id の重複
    expect(await d1.hasRun('run1')).toBe(true);
    const scope = { ver: RANKING_VERSION };
    expect((await d1.top(scope, 10)).map((r) => r.id)).toEqual([b, a]);
    expect((await d1.top({ ver: null }, 10)).map((r) => r.id)).toEqual([b, c, a]); // 同点は先の登録が上
    expect(await d1.countAbove(scope, 300)).toBe(1);
    const gh = await d1.topForGhosts(scope, 10);
    expect(gh.map((r) => [r.id, r.ghostOk, r.profile, r.profileVersion])).toEqual([
      [b, 0, null, null],
      [a, 1, '{"version":2}', 2],
    ]);
    await d1.saveProfile(b!, '{"x":1}', 2);
    expect((await d1.topForGhosts(scope, 1))[0]).toMatchObject({ profile: '{"x":1}', profileVersion: 2 });
    expect(await d1.hitRate('h', 10, 0, 0)).toBe(0);
    expect(await d1.hitRate('h', 11, 0, 0)).toBe(1);
    expect(await d1.hitRate('h', 12, 11, 0)).toBe(1); // since より前は数えない
  });
});

describe('保存期間：上位以外の古い記録を消す（Q-48、90日）', () => {
  const keep = RANKING_LIMITS.retainTopPerVersion;
  it('仮値：上位の件数は表に出す件数以上、保存期間は90日', () => {
    expect(keep).toBeGreaterThanOrEqual(RANKING_LIMITS.rankingSize);
    expect(RANKING_LIMITS.retentionMs).toBe(90 * DAY);
  });

  /** 同じ行を D1（SQLite）とメモリの両方に入れる */
  async function both(rows: NewScore[]): Promise<{ mem: MemoryStore; ids: number[] }> {
    const mem = new MemoryStore();
    const ids: number[] = [];
    for (const r of rows) {
      ids.push((await d1.insert(r))!);
      await mem.insert(r);
    }
    return { mem, ids };
  }
  const remaining = async (s: Store, ver: string) => (await s.top({ ver }, 1000)).map((r) => r.id);

  it('版ごとに上位 keep 件は古くても残し、それより下で保存期間を過ぎたものだけ消す（D1 とメモリで同じ結果）', async () => {
    const now = 1_900_000_000_000;
    const rows: NewScore[] = [];
    // 今の版：40件（点数 4000〜100）。点数が高いものほど古い／偶数番目は保存期間を過ぎている
    for (let i = 0; i < 40; i++) rows.push(row({ score: 4000 - i * 100, createdAt: now - (i % 2 === 0 ? 120 : 10) * DAY - i }));
    // 古い版：5件、すべて保存期間を過ぎているが上位 keep 件以内なので残る
    for (let i = 0; i < 5; i++) rows.push(row({ ver: 'r1-d1-c1', score: 50 + i, createdAt: now - 200 * DAY }));
    // 今の版の下位でも、保存期間内（ちょうど境目の1ms 手前）は残す
    rows.push(row({ score: 1, createdAt: now - 90 * DAY }));
    rows.push(row({ score: 2, createdAt: now - 90 * DAY - 1 }));
    const { mem, ids } = await both(rows);
    const before = await remaining(d1, RANKING_VERSION);
    const top = before.slice(0, keep);

    const gone = await purgeExpired(d1, now);
    expect(await purgeExpired(mem, now)).toBe(gone);
    // 31位以下（今の版）：40件のうち10件 ＋ 点数1・2 の2件。そのうち保存期間を過ぎたのは偶数番目の5件 ＋ 点数2
    expect(gone).toBe(6);
    const after = await remaining(d1, RANKING_VERSION);
    expect(after).toEqual(await remaining(mem, RANKING_VERSION));
    expect(after.slice(0, keep)).toEqual(top); // 表（とゴーストの候補）は変わらない
    expect(after).toContain(ids[46 - 1]); // 点数1（ちょうど90日）は残る
    expect(after).not.toContain(ids[47 - 1]); // 点数2（90日と1ms）は消える
    expect((await remaining(d1, 'r1-d1-c1')).length).toBe(5);
    expect(await purgeExpired(d1, now)).toBe(0); // 2回目は何もしない
  });

  it('1回に消すのは purgeBatchMax 件まで、古い順', async () => {
    const now = 2_000_000_000_000;
    const rows: NewScore[] = [];
    for (let i = 0; i < keep + 8; i++) rows.push(row({ score: 10_000 - i, createdAt: now - 100 * DAY - i }));
    const { mem } = await both(rows);
    const kept = await d1.purgeOld(now - 90 * DAY, keep, 3);
    expect(kept).toBe(3);
    expect(await mem.purgeOld(now - 90 * DAY, keep, 3)).toBe(3);
    const left = await remaining(d1, RANKING_VERSION);
    expect(left).toEqual(await remaining(mem, RANKING_VERSION));
    // 31位以下の8件は点数が低いほど古い → 最も古い（最下位の）3件が先に消える
    expect(left).toHaveLength(keep + 5);
  });

  it('cron の入口（scheduled）は予定時刻を基準に消す。秘密の鍵がなければ API は 500 で止まる', async () => {
    const t = 2_100_000_000_000;
    for (let i = 0; i < keep + 2; i++) await d1.insert(row({ score: 900 - i, createdAt: t - 91 * DAY }));
    const env = { DB: sqliteD1(db), TOKEN_SECRET: '', ALLOWED_ORIGINS: '' };
    await worker.scheduled({ scheduledTime: t }, env);
    expect((await d1.top({ ver: RANKING_VERSION }, 100)).length).toBe(keep);
    const res = await worker.fetch(new Request('https://x/api/run'), env);
    expect(res.status).toBe(500);
  });
});
