import { beforeEach, describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import { encodeLog } from '../src/core/replay.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { RANKING_VERSION } from '../src/net/rankingTarget.ts';
import { ANIMAL_IDS } from '../src/render/animals.ts';
import type { RankingResponse, RunResponse, SubmitResponse } from '../src/net/rankingTypes.ts';
import { createHandler, LIMITS } from '../server/src/handler.ts';
import { MemoryStore } from '../server/src/store.ts';
import { signTicket, verifyTicket } from '../server/src/token.ts';
import { verifyRun } from '../server/src/verify.ts';
import { playOfficial } from './ranking-helpers.ts';

const ORIGIN = 'https://kanji-run.example';
const SECRET = 'test-secret';
const API = 'https://ranking.example';
const VERS = { ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION };

let store: MemoryStore;
let clock: number;
let handle: (req: Request) => Promise<Response>;

beforeEach(() => {
  store = new MemoryStore();
  clock = 1_800_000_000_000;
  handle = createHandler({ store, secret: SECRET, now: () => clock, allowedOrigins: [ORIGIN] });
});

const get = async <T>(path: string) => (await (await handle(new Request(API + path, { headers: { Origin: ORIGIN } }))).json()) as T;

async function post(body: unknown, opt: { origin?: string | null; ip?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'text/plain', 'CF-Connecting-IP': opt.ip ?? '1.2.3.4' };
  if (opt.origin !== null) headers.Origin = opt.origin ?? ORIGIN;
  const res = await handle(new Request(API + '/api/scores', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as SubmitResponse & { error?: string } };
}

/** 整理券をもらって遊び、ゲーム内でかかった時間だけ時計を進めて、送る内容を作る */
async function playRun(rngSeed: number, opt: { animal?: string; accuracy?: number } = {}) {
  const run = await get<RunResponse>('/api/run');
  const g = playOfficial(run.seed, { rngSeed, accuracy: opt.accuracy ?? 0.85 });
  expect(g.status).toBe('over');
  clock += g.now + 5000;
  return {
    game: g,
    body: { token: run.token, animal: opt.animal ?? 'shiba', log: encodeLog(g.inputs)!, score: g.score, ...VERS },
  };
}

describe('整理券', () => {
  it('署名を確かめられ、改ざんは拒否', async () => {
    const tk = { r: 'a'.repeat(24), s: 123, t: 1000, v: 2, d: 3, c: 3 };
    const token = await signTicket(tk, SECRET);
    expect(await verifyTicket(token, SECRET)).toEqual(tk);
    expect(await verifyTicket(token, 'other')).toBeNull();
    const [body, sig] = token.split('.');
    const forged = btoa(JSON.stringify({ ...tk, s: 999 })).replace(/=+$/, '');
    expect(await verifyTicket(`${forged}.${sig}`, SECRET)).toBeNull();
    expect(await verifyTicket(`${body}.${sig}.x`, SECRET)).toBeNull();
    expect(await verifyTicket(123, SECRET)).toBeNull();
    expect(await verifyTicket('', SECRET)).toBeNull();
  });

  it('GET /api/run は毎回ちがうシードと整理券を返し、版を添える', async () => {
    const a = await get<RunResponse>('/api/run');
    const b = await get<RunResponse>('/api/run');
    expect(a).toMatchObject(VERS);
    expect(a.token).not.toBe(b.token);
    const t = (await verifyTicket(a.token, SECRET))!;
    expect(t.s).toBe(a.seed);
    expect([t.v, t.d, t.c]).toEqual([RULE_VERSION, DATA_VERSION, COURSE_CONFIG_VERSION]);
  });
});

describe('再計算（verifyRun）', () => {
  it('ボードの設定で遊んだ記録は、サーバーの再計算と点数・ゲート数が一致', () => {
    for (const seed of [11, 22, 33]) {
      const g = playOfficial(seed, { accuracy: 0.9 });
      const v = verifyRun(seed, encodeLog(g.inputs)!, g.score);
      expect(v.ok && v.game.nextGate).toBe(g.nextGate); // 検証で再生したゲーム（傾向を作るのに使う）
      const { game: _game, ...rest } = v as Extract<typeof v, { ok: true }>;
      expect(rest).toEqual({ ok: true, score: g.score, gates: g.nextGate, level: g.level, correct: g.summary().correct, maxCombo: g.summary().maxCombo, playMs: g.now });
    }
  });

  it('途中でやめた記録は、終了まで進めると点数が合わず拒否', () => {
    // 入力がなくてもレーンにとどまって判定が続くので、replay は終了まで進む。点数はブラウザの点数と一致しない
    const g = playOfficial(44, { accuracy: 1, maxMs: 20_000 });
    expect(g.status).toBe('playing');
    const v = verifyRun(44, encodeLog(g.inputs)!, g.score);
    expect(v.ok).toBe(false);
  });

  it('上限時間までに終わらない記録は notOver', () => {
    const g = playOfficial(55, { accuracy: 0.8 });
    const v = verifyRun(55, encodeLog(g.inputs)!, g.score, 1000);
    expect(v).toEqual({ ok: false, why: 'notOver' });
  });
});

describe('登録（POST /api/scores）', () => {
  it('正しく遊んだ記録は登録され、順位と上位の表が返る', async () => {
    const { body, game } = await playRun(1);
    expect(game.score).toBeGreaterThan(0);
    const r = await post(body);
    expect(r.status).toBe(200);
    expect(r.body.rank).toBe(1);
    expect(r.body.entries).toEqual([{ id: r.body.id, rank: 1, animal: 'shiba', score: game.score, gates: game.nextGate, level: game.level, at: clock }]);
    expect(store.rows[0]).toMatchObject({ ver: RANKING_VERSION, animal: 'shiba', playMs: game.now, maxCombo: game.summary().maxCombo });
    const list = await get<RankingResponse>('/api/ranking');
    expect(list.entries.map((e) => e.score)).toEqual([game.score]);
    expect(list).toMatchObject(VERS);
  });

  it('同じ動物も登録でき、点数の高い順・同点は先に登録した順（同じ順位）', async () => {
    const a = await playRun(2, { animal: 'cat' });
    expect((await post(a.body)).status).toBe(200);
    const b = await playRun(3, { animal: 'cat' });
    expect((await post(b.body)).status).toBe(200);
    clock += LIMITS.rankingCacheMs;
    const list = await get<RankingResponse>('/api/ranking');
    expect(list.entries.map((e) => e.animal)).toEqual(['cat', 'cat']);
    const scores = list.entries.map((e) => e.score);
    expect(scores).toEqual([...scores].sort((x, y) => y - x));
  });

  it('12種類の動物はどれも登録できる', async () => {
    for (const [i, id] of ANIMAL_IDS.entries()) {
      const { body, game } = await playRun(200 + i, { animal: id, accuracy: 0.95 });
      expect(game.score).toBeGreaterThan(0);
      const r = await post(body, { ip: `10.0.0.${i}` });
      expect(r.body.error).toBeUndefined();
      expect(r.body.entries.find((e) => e.id === r.body.id)!.animal).toBe(id);
    }
  });

  it('呼び出し元が公開URL・localhost 以外なら拒否', async () => {
    const { body } = await playRun(5);
    expect((await post(body, { origin: null })).body.error).toBe('origin');
    expect((await post(body, { origin: 'https://evil.example' })).body.error).toBe('origin');
    expect((await post(body, { origin: 'http://localhost:5173' })).status).toBe(200);
  });

  it(`同じ接続元から一定時間に ${LIMITS.rateMax} 回まで`, async () => {
    for (let i = 0; i < LIMITS.rateMax; i++) expect((await post('{}', { ip: '9.9.9.9' })).body.error).toBe('animal');
    expect((await post('{}', { ip: '9.9.9.9' })).body.error).toBe('rate');
    expect((await post('{}', { ip: '8.8.8.8' })).body.error).toBe('animal');
    clock += LIMITS.rateWindowMs + 1;
    expect((await post('{}', { ip: '9.9.9.9' })).body.error).toBe('animal');
  });

  it('12種類の動物の ID 以外は拒否（名前・おまかせ・大文字違い・なし・数値も）', async () => {
    const { body } = await playRun(6);
    const { animal: _drop, ...noAnimal } = body;
    for (const [i, bad] of ['', 'omakase', 'Shiba', 'しばいぬ', 'dog', 'shiba ', 3, null].entries()) {
      expect((await post({ ...body, animal: bad }, { ip: `6.6.6.${i}` })).body.error).toBe('animal');
    }
    expect((await post(noAnimal, { ip: '6.6.7.1' })).body.error).toBe('animal');
    expect((await post({ ...noAnimal, name: 'はにわ' }, { ip: '6.6.7.2' })).body.error).toBe('animal');
    // 断られた送信では整理券は使われていない
    expect((await post(body, { ip: '6.6.7.3' })).status).toBe(200);
  });

  it('整理券の改ざん・期限切れ・版違いは拒否', async () => {
    const { body } = await playRun(7);
    expect((await post({ ...body, token: body.token.slice(0, -2) + 'AA' })).body.error).toBe('token');
    expect((await post({ ...body, ruleVersion: RULE_VERSION + 1 })).body.error).toBe('version');
    expect((await post({ ...body, dataVersion: DATA_VERSION - 1 })).body.error).toBe('version');
    expect((await post({ ...body, courseConfigVersion: COURSE_CONFIG_VERSION - 1 })).body.error).toBe('version');
    const oldData = await signTicket({ r: 'b'.repeat(24), s: 1, t: clock, v: RULE_VERSION, d: DATA_VERSION - 1, c: COURSE_CONFIG_VERSION }, SECRET);
    expect((await post({ ...body, token: oldData })).body.error).toBe('version');
    clock += LIMITS.ticketTtlMs;
    expect((await post(body)).body.error).toBe('token');
  });

  it('同じ整理券は2回使えない（使い回し）', async () => {
    const { body } = await playRun(8);
    expect((await post(body)).status).toBe(200);
    const again = await post(body);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('duplicate');
    expect(store.rows).toHaveLength(1);
  });

  it('点数の書き換え・記録の改ざん・別のシードの記録は拒否', async () => {
    const { body } = await playRun(9);
    expect((await post({ ...body, score: body.score + 100 })).body.error).toBe('invalid');
    // 記録を途中で切る（判定が変わって点数が合わない）
    expect((await post({ ...body, log: body.log.split(',').slice(0, 5).join(',') })).body.error).toBe('invalid');
    // 入力の左右を入れ替える
    const flipped = body.log
      .split(',')
      .map((x) => (parseInt(x, 36) ^ 1).toString(36))
      .join(',');
    expect((await post({ ...body, log: flipped })).body.error).toBe('invalid');
    expect((await post({ ...body, log: 'not a log' })).body.error).toBe('invalid');
    // 別の整理券（別のシード）で遊んだ記録を、この整理券で出す
    const other = await playRun(10);
    expect((await post({ ...body, log: other.body.log, score: other.body.score })).body.error).toBe('invalid');
    expect((await post('not json')).body.error).toBe('invalid');
    expect(store.rows).toHaveLength(0);
    // 元の記録はまだ登録できる
    expect((await post(body)).status).toBe(200);
  });

  it('0点は登録できない', async () => {
    const run = await get<RunResponse>('/api/run');
    clock += 120_000;
    const r = await post({ token: run.token, animal: 'cat', log: '', score: 0, ...VERS });
    expect(r.body.error).toBe('invalid');
  });

  it('発行からの実際の経過時間がゲーム内のプレイ時間より短ければ拒否', async () => {
    const run = await get<RunResponse>('/api/run');
    const g = playOfficial(run.seed, { rngSeed: 12 });
    clock += g.now - LIMITS.wallSlackMs - 1000;
    const body = { token: run.token, animal: 'fox', log: encodeLog(g.inputs)!, score: g.score, ...VERS };
    expect((await post(body)).body.error).toBe('invalid');
    clock += 2000;
    expect((await post(body)).status).toBe(200);
  });

  it('大きすぎる送信は拒否', async () => {
    expect((await post('x'.repeat(LIMITS.maxBodyBytes + 1))).body.error).toBe('toolarge');
  });

  it(`上位 ${LIMITS.rankingSize} 件まで返し、31位以下も残して順位を数える`, async () => {
    // 再計算を省くため、保存先に直接入れる
    for (let i = 0; i < LIMITS.rankingSize + 5; i++) {
      store.insertLegacy({ runId: `x${i}`, ver: RANKING_VERSION, animal: ANIMAL_IDS[i % ANIMAL_IDS.length]!, score: 1000 + i * 10, gates: 10, level: 1, correct: 9, maxCombo: 5, playMs: 30000, seed: i, createdAt: clock + i });
    }
    // 版の違う記録は表に出ない（SPLIT_BY_VERSION）
    store.insertLegacy({ runId: 'old', ver: 'r1-d1-c1', animal: 'pig', score: 999999, gates: 1, level: 1, correct: 1, maxCombo: 1, playMs: 1, seed: 1, createdAt: clock });
    const list = await get<RankingResponse>('/api/ranking');
    expect(list.entries).toHaveLength(LIMITS.rankingSize);
    expect(list.entries[0]!.score).toBe(1000 + (LIMITS.rankingSize + 4) * 10);
    expect(list.entries.some((e) => e.score === 999999)).toBe(false);
    // 下位の記録で登録すると、表には出ないが順位は返る
    const { body, game } = await playRun(13, { accuracy: 0.5 });
    expect(game.score).toBeLessThan(1000);
    const r = await post(body);
    expect(r.status).toBe(200);
    expect(r.body.rank).toBe(LIMITS.rankingSize + 6);
    expect(r.body.entries.some((e) => e.id === r.body.id)).toBe(false);
  });

  it('知らない道は 404', async () => {
    const r2 = await handle(new Request(API + '/api/x', { headers: { Origin: ORIGIN } }));
    expect(r2.status).toBe(404);
  });

  it('CORS：許可した呼び出し元にだけ許可の見出しを返す', async () => {
    const ok = await handle(new Request(API + '/api/scores', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:5173' } }));
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('http://127.0.0.1:5173');
    const ng = await handle(new Request(API + '/api/scores', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }));
    expect(ng.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('一度も操作しなかったプレイ（操作記録が空文字）', () => {
  it('空の操作記録でも終了まで再計算して、ブラウザと同じ点数なら登録できる', async () => {
    // 左右を一度も押さずに終わる（最初のレーンにとどまって判定が続く）。
    // シードはサーバーの乱数なので、0点で終わるシード（登録できない）は引き直す
    let run = await get<RunResponse>('/api/run');
    let g = playOfficial(run.seed, { accuracy: 0, maxMs: 0 });
    g.advanceTo(2 * 60 * 60 * 1000);
    for (let i = 0; i < 50 && g.score <= 0; i++) {
      run = await get<RunResponse>('/api/run');
      g = playOfficial(run.seed, { accuracy: 0, maxMs: 0 });
      g.advanceTo(2 * 60 * 60 * 1000);
    }
    expect(g.status).toBe('over');
    expect(g.inputs).toHaveLength(0);
    const log = encodeLog(g.inputs)!;
    expect(log).toBe('');
    expect(g.score).toBeGreaterThan(0);
    const v = verifyRun(run.seed, log, g.score);
    expect(v).toMatchObject({ ok: true, score: g.score, gates: g.nextGate, playMs: g.now });
    clock += g.now + 1000;
    const r = await post({ token: run.token, animal: 'chick', log, score: g.score, ...VERS });
    expect(r.status).toBe(200);
    expect(r.body.entries[0]).toMatchObject({ animal: 'chick', score: g.score, gates: g.nextGate });
  });

  it('空の操作記録でも点数を書き換えたら拒否', async () => {
    const run = await get<RunResponse>('/api/run');
    const g = playOfficial(run.seed, { accuracy: 0, maxMs: 0 });
    g.advanceTo(2 * 60 * 60 * 1000);
    clock += g.now + 1000;
    expect((await post({ token: run.token, animal: 'cat', log: '', score: g.score + 1, ...VERS })).body.error).toBe('invalid');
  });
});
