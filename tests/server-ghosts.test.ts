import { beforeEach, describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import { decodeLog, encodeLog, replay } from '../src/core/replay.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { courseFactory, DATA_VERSION_STR } from '../src/app/run.ts';
import { RANKING_LIMITS } from '../src/net/rankingConfig.ts';
import { RANKING_VERSION, rankingSetup } from '../src/net/rankingTarget.ts';
import type { GhostsResponse, RankingResponse, RunResponse, SubmitResponse } from '../src/net/rankingTypes.ts';
import { ANIMAL_IDS } from '../src/render/animals.ts';
import { createHandler, parseGhostQuery, pickGhosts } from '../server/src/handler.ts';
import { GHOST_VERSION, isGhostRecord, prepareGhost, type GhostRecord } from '../src/core/ghost.ts';
import { ghostContext } from '../server/src/verify.ts';
import { MemoryStore, type NewScore } from '../server/src/store.ts';
import { playOfficial } from './ranking-helpers.ts';

/**
 * ゴースト CPU の試作：登録で操作記録と版を保存し、GET /api/ghosts?n=&seed= で返す
 */

const ORIGIN = 'https://kanji-run.example';
const API = 'https://ranking.example';
const VERS = { ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION };
const CUR = { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION };

let store: MemoryStore;
let clock: number;
let rnd: number;
let handle: (req: Request) => Promise<Response>;

beforeEach(() => {
  store = new MemoryStore();
  clock = 1_800_000_000_000;
  rnd = 0;
  handle = createHandler({ store, secret: 's', now: () => clock, allowedOrigins: [ORIGIN], rand: () => rnd });
});

const get = async <T>(path: string) => (await (await handle(new Request(API + path, { headers: { Origin: ORIGIN } }))).json()) as T;
const ghosts = (q = '') => get<GhostsResponse>(`/api/ghosts${q}`);

/** 送信に ghostOk を入れない */
const OMIT = Symbol('omit');

async function playAndPost(rngSeed: number, animal: string, ghostOk: unknown = true) {
  const run = await get<RunResponse>('/api/run');
  const g = playOfficial(run.seed, { rngSeed, accuracy: 0.9 });
  clock += g.now + 5000;
  const log = encodeLog(g.inputs)!;
  const res = await handle(
    new Request(API + '/api/scores', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'text/plain', 'CF-Connecting-IP': `1.1.1.${rngSeed}` },
      body: JSON.stringify({ token: run.token, animal, log, score: g.score, ...VERS, ...(ghostOk === OMIT ? {} : { ghostOk }) }),
    }),
  );
  return { seed: run.seed, g, log, res: (await res.json()) as SubmitResponse & { error?: string } };
}

let runNo = 0;
/** 再計算を省いて保存先に直接入れる（ゴーストの選び方の確認用） */
function put(score: number, over: Partial<NewScore> = {}): number {
  const s: NewScore = {
    runId: `r${runNo++}`,
    ver: RANKING_VERSION,
    animal: ANIMAL_IDS[runNo % ANIMAL_IDS.length]!,
    score,
    gates: 10,
    level: 1,
    correct: 9,
    maxCombo: 3,
    playMs: 30_000,
    seed: 1000 + runNo,
    createdAt: clock + runNo,
    log: '0,1',
    ghostOk: true,
    profile: null,
    profileVersion: null,
    ...VERS,
    ...over,
  };
  const id = store.rows.length + 1;
  store.rows.push({ ...s, id });
  return id;
}

describe('登録で操作記録と版を保存する', () => {
  it('検証した log・ルール/データ/コース設定の版がそのまま残る', async () => {
    const { res, log, seed } = await playAndPost(1, 'cat');
    expect(res.error).toBeUndefined();
    expect(store.rows[0]).toMatchObject({ seed, log, ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION });
  });
});

describe('ゴーストに使ってよいか（Q-48）', () => {
  it('本人が選んだ値を保存し、ON の記録だけをゴーストに出す（なし・true 以外は OFF 扱い）', async () => {
    const on = await playAndPost(11, 'cat', true);
    const off = await playAndPost(12, 'fox', false);
    const none = await playAndPost(13, 'pig', OMIT);
    const str = await playAndPost(14, 'frog', 'true');
    for (const r of [on, off, none, str]) expect(r.res.error).toBeUndefined();
    expect(store.rows.map((r) => r.ghostOk)).toEqual([true, false, false, false]);
    // ランキングには4件とも載る（ゴーストに出すかどうかだけが違う）
    expect((await get<RankingResponse>('/api/ranking')).entries).toHaveLength(4);
    const gs = (await ghosts('?n=10')).ghosts;
    expect(gs.map((g) => g.animal)).toEqual(['cat']);
  });

  it('OFF の記録も順位には数える（ゴーストの rank は表と同じ）', async () => {
    put(900, { ghostOk: false });
    put(800, { ghostOk: true });
    const gs = (await ghosts()).ghosts;
    expect(gs.map((g) => [g.score, g.rank])).toEqual([[800, 2]]);
  });

  it('この項目ができる前の行（ghostOk なし）はゴーストに出さない', async () => {
    store.insertLegacy({ runId: 'old', ver: RANKING_VERSION, animal: 'bear', score: 500, gates: 5, level: 0, correct: 5, maxCombo: 5, playMs: 1, seed: 7, createdAt: clock });
    expect(store.rows[0]!.ghostOk).toBe(false);
    expect((await ghosts()).ghosts).toEqual([]);
  });
});

describe('GET /api/ghosts', () => {
  it('予定の GhostRecord の形で返し、返った log を再生すると同じ点数になる（名前などの個人情報はない）', async () => {
    const a = await playAndPost(2, 'fox');
    const b = await playAndPost(3, 'pig');
    expect([a.res.error, b.res.error]).toEqual([undefined, undefined]);
    const r = await ghosts('?n=5');
    expect(r).toMatchObject(VERS);
    expect(r.ghosts).toHaveLength(2);
    const ranking = await get<RankingResponse>('/api/ranking');
    for (const gh of r.ghosts) {
      expect(Object.keys(gh).sort()).toEqual(['animal', 'gates', 'id', 'log', 'profile', 'rank', 'score', 'seed', 'ver']);
      expect(gh.ver).toEqual(CUR);
      const entry = ranking.entries.find((e) => e.id === gh.id)!;
      expect({ rank: gh.rank, animal: gh.animal, score: gh.score, gates: gh.gates }).toEqual({ rank: entry.rank, animal: entry.animal, score: entry.score, gates: entry.gates });
      const { cfg, courseCfg } = rankingSetup();
      const rep = replay({ seed: gh.seed, cfg, makeCourse: courseFactory(courseCfg), dataVersion: DATA_VERSION_STR }, decodeLog(gh.log)!);
      expect(rep.ended).toBe('over');
      expect(rep.score).toBe(gh.score);
    }
  });

  it('コアの GhostRecord として受け取れ、prepareGhost で再生が記録と一致する（verified）', async () => {
    const a = await playAndPost(5, 'hamster');
    expect(a.res.error).toBeUndefined();
    const [gh] = (await ghosts()).ghosts;
    expect(isGhostRecord(gh)).toBe(true);
    const rec: GhostRecord = gh!;
    const { cfg, courseCfg } = rankingSetup();
    const p = prepareGhost(rec, { cfg, makeCourse: courseFactory(courseCfg), ver: CUR });
    expect(p).toMatchObject({ verified: true, sameVersion: true });
    // 登録時に保存した傾向は、受け取った側が普通のコースで prepareGhost して作る傾向と同じ（Q-44 の 22）
    expect(gh!.profile).toEqual(p.profile);
  });

  it('log のない古い行・版の違う行・表に載っていない行（31位以下）は返さない', async () => {
    store.insertLegacy({ runId: 'legacy', ver: RANKING_VERSION, animal: 'bear', score: 99_999, gates: 1, level: 0, correct: 1, maxCombo: 1, playMs: 1, seed: 7, createdAt: clock });
    put(88_888, { ruleVersion: RULE_VERSION - 1 });
    put(77_777, { ver: 'r1-d1-c1', ruleVersion: 1, dataVersion: 1, courseConfigVersion: 1 });
    for (let i = 0; i < RANKING_LIMITS.rankingSize + 5; i++) put(1000 - i);
    const r = await ghosts(`?n=${RANKING_LIMITS.ghostMax}`);
    expect(r.ghosts.map((g) => g.score).some((s) => s >= 77_777)).toBe(false);
    // 表は legacy(1位)・版違い(2位)・その下に 1000〜。表の30位までに入るのは 1000〜973 の28件
    const ranking = await get<RankingResponse>('/api/ranking');
    const shown = new Set(ranking.entries.map((e) => e.id));
    for (const g of r.ghosts) expect(shown.has(g.id)).toBe(true);
    expect(Math.min(...r.ghosts.map((g) => g.score))).toBeGreaterThanOrEqual(1000 - (RANKING_LIMITS.rankingSize - 3));
    expect(r.ghosts[0]!.rank).toBeGreaterThanOrEqual(3); // 順位は表と同じ数え方（上の2件も数える）
  });

  it('seed が同じ記録を優先し、残りは順位がばらけるように選ぶ', async () => {
    for (let i = 0; i < 30; i++) put(3000 - i * 10, { seed: i === 17 ? 4242 : i === 25 ? 4242 : 100 + i });
    rnd = 0;
    let r = await ghosts('?n=4&seed=4242');
    expect(r.ghosts.map((g) => g.seed).slice(0, 2)).toEqual([4242, 4242]);
    expect(r.ghosts.map((g) => g.rank)).toEqual([18, 26, 1, 15]); // 残り28件を2区間に分け、各区間の先頭
    clock += RANKING_LIMITS.rankingCacheMs;
    rnd = 0.999;
    r = await ghosts('?n=3');
    expect(r.ghosts.map((g) => g.rank)).toEqual([10, 20, 30]); // 30件を3区間に分け、各区間の最後
    rnd = 0.5;
    r = await ghosts('?n=3&seed=1');
    expect(r.ghosts.map((g) => g.rank)).toEqual([6, 16, 26]); // 一致なしは順位だけでばらける
  });

  it('候補が n 件より少なければ全部。記録がなければ空', async () => {
    expect((await ghosts()).ghosts).toEqual([]);
    put(500);
    put(400);
    clock += RANKING_LIMITS.rankingCacheMs;
    expect((await ghosts('?n=5')).ghosts.map((g) => g.score)).toEqual([500, 400]);
  });

  it('登録すると候補を取り直す（キャッシュを捨てる）', async () => {
    expect((await ghosts()).ghosts).toHaveLength(0);
    const a = await playAndPost(4, 'chick');
    expect(a.res.error).toBeUndefined();
    expect((await ghosts()).ghosts.map((g) => g.animal)).toEqual(['chick']);
  });

  it('CORS はランキングの取得と同じ（公開URL・localhost に返す）', async () => {
    const res = await handle(new Request(API + '/api/ghosts', { headers: { Origin: 'http://localhost:5173' } }));
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
  });
});

describe('ゴーストの選び方（部品）', () => {
  const q = (s: string) => parseGhostQuery(new URLSearchParams(s));
  it('n は1〜上限（なし・不正は既定）、seed は32ビット符号なし整数（不正は null）', () => {
    expect(q('')).toEqual({ n: RANKING_LIMITS.ghostDefault, seed: null });
    expect(q('n=0').n).toBe(1);
    expect(q('n=99').n).toBe(RANKING_LIMITS.ghostMax);
    expect(q('n=-1').n).toBe(RANKING_LIMITS.ghostDefault);
    expect(q('n=2.5').n).toBe(RANKING_LIMITS.ghostDefault);
    expect(q('seed=4294967295').seed).toBe(4294967295);
    expect(q('seed=4294967296').seed).toBeNull();
    expect(q('seed=-3').seed).toBeNull();
    expect(q('seed=abc').seed).toBeNull();
  });

  it('シード一致が n 件以上なら一致だけ。重複して選ばない', () => {
    const c = Array.from({ length: 10 }, (_, i) => ({ seed: i < 6 ? 9 : i }));
    expect(pickGhosts(c, 3, 9, () => 0)).toEqual(c.slice(0, 3));
    for (const r of [0, 0.3, 0.7, 0.9999]) {
      const p = pickGhosts(c, 7, null, () => r);
      expect(new Set(p).size).toBe(7);
    }
  });
});

describe('ゴーストの傾向を登録時に作って保存する（Q-44 の 22・R-49）', () => {
  const full = () => {
    const { cfg, courseCfg } = rankingSetup();
    return { cfg, makeCourse: courseFactory(courseCfg), ver: CUR };
  };
  const rowOf = (id: number) => store.rows.find((r) => r.id === id)!;

  it('ghostOk の記録だけ、今の GHOST_VERSION の傾向を保存する（出さない記録には作らない）', async () => {
    const a = await playAndPost(21, 'cat', true);
    const b = await playAndPost(22, 'shiba', false);
    const c = await playAndPost(23, 'fox', OMIT);
    expect([a.res.error, b.res.error, c.res.error]).toEqual([undefined, undefined, undefined]);
    const ra = rowOf(a.res.id);
    expect(ra.profileVersion).toBe(GHOST_VERSION);
    expect(JSON.parse(ra.profile!)).toMatchObject({ version: GHOST_VERSION, gates: ra.gates });
    for (const r of [rowOf(b.res.id), rowOf(c.res.id)]) expect([r.profile, r.profileVersion]).toEqual([null, null]);
  });

  it('保存した傾向は、コアの prepareGhost（普通のコース・骨組みのコース）で作る傾向と同じで、JSON で崩れない', async () => {
    let n = 0;
    for (const rngSeed of [31, 32, 33, 34, 35, 36]) {
      const p = await playAndPost(rngSeed, 'rabbit');
      if (p.res.error) continue; // 0点のプレイは登録されない
      n++;
      const row = rowOf(p.res.id);
      const rec: GhostRecord = { id: row.id, rank: 1, animal: row.animal, score: row.score, gates: row.gates, seed: row.seed, log: row.log!, ver: CUR };
      const saved = JSON.parse(row.profile!);
      const byFull = prepareGhost(rec, full());
      const bySkeleton = prepareGhost(rec, ghostContext());
      expect(byFull.verified && bySkeleton.verified).toBe(true);
      expect(saved).toEqual(byFull.profile);
      expect(saved).toEqual(bySkeleton.profile);
      expect(JSON.parse(JSON.stringify(byFull.profile))).toEqual(byFull.profile); // Infinity・NaN がない
    }
    expect(n).toBeGreaterThanOrEqual(4);
  });

  it('/api/ghosts は保存した傾向をそのまま返し、作り直さない', async () => {
    const a = await playAndPost(41, 'pig');
    expect(a.res.error).toBeUndefined();
    // 保存した中身がそのまま返ることを見るため、目印をつけた傾向に書き換える
    const marked = { ...JSON.parse(rowOf(a.res.id).profile!), gates: 12345 };
    rowOf(a.res.id).profile = JSON.stringify(marked);
    const [gh] = (await ghosts()).ghosts;
    expect(gh!.profile).toEqual(marked);
    expect(store.saveCalls).toBe(0);
  });

  it('傾向がない（0004 より前の行）・版が違う傾向は、選ばれたときに操作記録から作り直して書き戻す（1回に ghostProfileRebuildMax 件まで）', async () => {
    const ids: number[] = [];
    for (const rngSeed of [51, 52, 53, 54, 55]) {
      const p = await playAndPost(rngSeed, 'panda');
      if (!p.res.error) ids.push(p.res.id);
      if (ids.length === 3) break;
    }
    expect(ids).toHaveLength(3);
    const want = new Map(ids.map((id) => [id, JSON.parse(rowOf(id).profile!)]));
    rowOf(ids[0]!).profile = null;
    rowOf(ids[0]!).profileVersion = null;
    rowOf(ids[1]!).profile = JSON.stringify({ version: 1, old: true });
    rowOf(ids[1]!).profileVersion = 1;
    rowOf(ids[2]!).profile = null;
    rowOf(ids[2]!).profileVersion = null;
    const max = RANKING_LIMITS.ghostProfileRebuildMax;
    let made = 0;
    for (let round = 1; round <= 3; round++) {
      const r = await ghosts('?n=3');
      expect(r.ghosts).toHaveLength(3);
      made = Math.min(3, made + max);
      expect(store.saveCalls).toBe(made);
      expect(r.ghosts.filter((g) => g.profile !== null)).toHaveLength(made);
      for (const g of r.ghosts) if (g.profile) expect(g.profile).toEqual(want.get(g.id)); // 作り直しても登録時と同じ
      clock += round === 1 ? 0 : RANKING_LIMITS.rankingCacheMs; // キャッシュの中でも、切れたあとでも続きを作る
    }
    for (const id of ids) {
      expect(rowOf(id).profileVersion).toBe(GHOST_VERSION);
      expect(JSON.parse(rowOf(id).profile!)).toEqual(want.get(id));
    }
  });

  it('作り直せない記録（再生が合わない）は profile: null のまま、版を今のものにして取得のたびには作り直さない', async () => {
    const id = put(5000); // log '0,1' は再生しても点数が合わない
    let r = await ghosts();
    expect(r.ghosts.map((g) => [g.id, g.profile])).toEqual([[id, null]]);
    expect(store.saveCalls).toBe(1);
    expect([rowOf(id).profile, rowOf(id).profileVersion]).toEqual([null, GHOST_VERSION]);
    clock += RANKING_LIMITS.rankingCacheMs;
    r = await ghosts();
    expect(r.ghosts.map((g) => g.profile)).toEqual([null]);
    expect(store.saveCalls).toBe(1);
  });

  it('壊れた傾向の JSON は profile: null で返す（ゴーストとしては今までどおり返す）', async () => {
    const id = put(5000, { profile: '{', profileVersion: GHOST_VERSION });
    const r = await ghosts();
    expect(r.ghosts.map((g) => [g.id, g.profile])).toEqual([[id, null]]);
    expect(store.saveCalls).toBe(0);
  });
});
