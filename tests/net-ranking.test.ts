import { describe, expect, it } from 'vitest';
import { encodeLog } from '../src/core/replay.ts';
import { makeSpec, OFFICIAL_BEST_KEY, respec } from '../src/app/run.ts';
import { defaultSettings } from '../src/app/settings.ts';
import { isUsableGhost, RankingClient, usableProfile } from '../src/net/rankingClient.ts';
import { GHOST_VERSION } from '../src/core/ghost.ts';
import { RULE_VERSION } from '../src/core/config.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { RANKING_LIMITS } from '../src/net/rankingConfig.ts';
import { createHandler } from '../server/src/handler.ts';
import worker from '../server/src/index.ts';
import { MemoryStore } from '../server/src/store.ts';
import { LocalRanking } from '../src/ui/rankingLocal.ts';
import { hasSubmittableLog, initialAnimal, moveAnimal } from '../src/ui/rankingRegister.ts';
import { ANIMAL_IDS, resolveAnimal } from '../src/render/animals.ts';
import { playOfficial } from './ranking-helpers.ts';

const BASE = 'http://127.0.0.1:8789';

/** サーバーの処理を、通信の代わりに直接呼ぶ（ブラウザの Origin を付ける） */
function setup() {
  const store = new MemoryStore();
  const clock = { t: 1_800_000_000_000 };
  const handle = createHandler({ store, secret: 's', now: () => clock.t, allowedOrigins: [] });
  const fetchFn: typeof fetch = async (input, init) => {
    const req = new Request(String(input), init);
    const headers = new Headers(req.headers);
    headers.set('Origin', 'http://localhost:5173');
    return handle(new Request(req, { headers }));
  };
  const client = new RankingClient({ base: BASE, fetch: fetchFn, now: () => clock.t });
  return { store, clock, client };
}

describe('通信（RankingClient）', () => {
  it('通信先がなければ機能を出さない', async () => {
    const c = new RankingClient({ base: '' });
    expect(c.enabled).toBe(false);
    expect(await c.fetchRanking()).toBeNull();
    await c.prefetchRun();
    expect(c.takeRun()).toBeNull();
  });

  it('整理券を先に取り、そのシードで遊んで登録 → 表に出る', async () => {
    const { client, clock } = setup();
    await client.prefetchRun();
    expect(client.hasRun()).toBe(true);
    const run = client.takeRun()!;
    expect(client.takeRun()).toBeNull(); // 1回きり
    const g = playOfficial(run.seed, { accuracy: 0.9 });
    clock.t += g.now + 1000;
    const r = await client.submit({ token: run.token, animal: 'panda', log: encodeLog(g.inputs)!, score: g.score, ghostOk: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.res.rank).toBe(1);
    expect(client.cachedRanking()!.map((e) => e.animal)).toEqual(['panda']);
    expect((await client.fetchRanking())!.map((e) => e.score)).toEqual([g.score]);
    // 同じ整理券をもう一度
    const again = await client.submit({ token: run.token, animal: 'panda', log: encodeLog(g.inputs)!, score: g.score, ghostOk: true });
    expect(again).toEqual({ ok: false, error: 'duplicate' });
  });

  it('一度も操作しなかったプレイ（空の操作記録）も送れて登録される', async () => {
    const { client, clock } = setup();
    // シードはサーバーが乱数で決める。操作しないと0点で終わるシードもある（0点は登録できない）ので、点の入るシードを使う
    let run = null;
    let g = null;
    for (let i = 0; i < 50 && !(g && g.score > 0); i++) {
      await client.prefetchRun();
      run = client.takeRun()!;
      g = playOfficial(run.seed, { accuracy: 0, maxMs: 0 });
      g.advanceTo(2 * 60 * 60 * 1000);
    }
    if (!run || !g) throw new Error('unreachable');
    expect(g.score).toBeGreaterThan(0);
    const log = encodeLog(g.inputs);
    expect(log).toBe('');
    expect(hasSubmittableLog(log)).toBe(true);
    clock.t += g.now + 1000;
    const r = await client.submit({ token: run.token, animal: 'cat', log: log!, score: g.score, ghostOk: true });
    expect(r.ok).toBe(true);
  });

  it('送れる記録の判定：空文字は可、null（長すぎる・壊れた記録）だけ不可', () => {
    expect(hasSubmittableLog('')).toBe(true);
    expect(hasSubmittableLog('a,b')).toBe(true);
    expect(hasSubmittableLog(null)).toBe(false);
  });

  it('登録の動物：最初はそのプレイの動物（おまかせは割り当て後の動物）。矢印で端から反対側へ回る', () => {
    const s = defaultSettings();
    s.animal = 'fox';
    expect(initialAnimal(makeSpec(s))).toBe('fox');
    s.animal = 'omakase';
    const spec = makeSpec(s);
    expect(spec.animalOmakase).toBe(true);
    expect(ANIMAL_IDS).toContain(spec.animal);
    expect(initialAnimal(spec)).toBe(spec.animal);
    expect(initialAnimal({ animal: 'dog' as never })).toBe(ANIMAL_IDS[0]);
    expect(resolveAnimal('omakase', () => 0.99)).toBe(ANIMAL_IDS[11]);
    const first = ANIMAL_IDS[0]!;
    const last = ANIMAL_IDS[ANIMAL_IDS.length - 1]!;
    expect(moveAnimal(first, 'ArrowRight', 6)).toBe(ANIMAL_IDS[1]);
    expect(moveAnimal(first, 'ArrowLeft', 6)).toBe(last);
    expect(moveAnimal(last, 'ArrowRight', 6)).toBe(first);
    expect(moveAnimal(first, 'ArrowDown', 6)).toBe(ANIMAL_IDS[6]);
    expect(moveAnimal(first, 'ArrowUp', 6)).toBe(ANIMAL_IDS[6]);
    expect(moveAnimal(first, 'Enter', 6)).toBe(first);
  });

  it('古くなった整理券は使わない', async () => {
    const { client, clock } = setup();
    await client.prefetchRun();
    clock.t += RANKING_LIMITS.clientRunMaxAgeMs;
    expect(client.hasRun()).toBe(false);
    expect(client.takeRun()).toBeNull();
  });

  it('通信できないときは null・network（ゲームは止めない）', async () => {
    const c = new RankingClient({ base: BASE, fetch: async () => { throw new Error('offline'); } });
    expect(await c.fetchRanking()).toBeNull();
    await c.prefetchRun();
    expect(c.takeRun()).toBeNull();
    expect(await c.submit({ token: 'x', animal: 'cat', log: '', score: 1, ghostOk: false })).toEqual({ ok: false, error: 'network' });
  });

  it('ゴースト：登録した記録を fetchGhosts で受け取れる（seed を優先・件数の指定）', async () => {
    const { client, clock } = setup();
    const seeds: number[] = [];
    for (const [i, animal] of (['shiba', 'frog'] as const).entries()) {
      await client.prefetchRun();
      const run = client.takeRun()!;
      const g = playOfficial(run.seed, { rngSeed: 300 + i, accuracy: 0.95 });
      clock.t += g.now + 1000;
      const r = await client.submit({ token: run.token, animal, log: encodeLog(g.inputs)!, score: g.score, ghostOk: true });
      expect(r.ok).toBe(true);
      seeds.push(run.seed);
    }
    clock.t += RANKING_LIMITS.rankingCacheMs;
    const all = (await client.fetchGhosts({ n: 5 }))!;
    expect(all.map((g) => g.animal).sort()).toEqual(['frog', 'shiba']);
    const pref = (await client.fetchGhosts({ n: 1, seed: seeds[1] }))!;
    expect(pref).toHaveLength(1);
    expect(pref[0]).toMatchObject({ seed: seeds[1], animal: 'frog' });
    expect(all.every(isUsableGhost)).toBe(true);
    // 登録時にサーバーが作った傾向（Q-44 の 22）がつく
    for (const g of all) expect(g.profile).toMatchObject({ version: GHOST_VERSION, gates: g.gates });
  });

  it('ゴースト：傾向は、版が違う・形が合わなければ null にする（記録そのものは渡す。profile のない応答はそのまま）', async () => {
    const rec = { id: 1, rank: 1, animal: 'cat', score: 10, gates: 2, seed: 5, log: '', ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
    const prof = { version: GHOST_VERSION, gates: 2, minInterval: 1000, maxSpeedUps: 0, latency: [], latencyAfterStop: [], stay: [0, 2], waver: [0, 2], waverFirstMs: [], waverGapMs: [], acc: { all: [2, 2], byDiff: {}, byInterval: {}, byGenre: {} }, moveLate: [0, 0] };
    const list = [rec, { ...rec, id: 2, profile: null }, { ...rec, id: 3, profile: { ...prof, version: GHOST_VERSION - 1 } }, { ...rec, id: 4, profile: { version: GHOST_VERSION } }, { ...rec, id: 5, profile: prof }];
    const c = new RankingClient({ base: BASE, fetch: async () => new Response(JSON.stringify({ ghosts: list, ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION })) });
    const got = (await c.fetchGhosts())!;
    expect(got.map((g) => [g.id, g.profile])).toEqual([[1, undefined], [2, null], [3, null], [4, null], [5, prof]]);
    expect('profile' in got[0]!).toBe(false);
    expect(usableProfile('x')).toBeNull();
  });

  it('登録で「ゴーストに出してよい」を送る（選んだとおり）', async () => {
    const bodies: string[] = [];
    const c = new RankingClient({ base: BASE, fetch: async (_i, init) => { bodies.push(String(init?.body)); return new Response('{"error":"invalid"}', { status: 400 }); } });
    await c.submit({ token: 't', animal: 'cat', log: '', score: 1, ghostOk: false });
    await c.submit({ token: 't', animal: 'cat', log: '', score: 1, ghostOk: true });
    expect(bodies.map((b) => JSON.parse(b).ghostOk)).toEqual([false, true]);
  });

  it('ゴースト：機能なし・通信できないときは null、版の違う応答は空', async () => {
    expect(await new RankingClient({ base: '' }).fetchGhosts()).toBeNull();
    expect(await new RankingClient({ base: BASE, fetch: async () => { throw new Error('offline'); } }).fetchGhosts()).toBeNull();
    const old = new RankingClient({ base: BASE, fetch: async () => new Response(JSON.stringify({ ghosts: [], ruleVersion: 0, dataVersion: 0, courseConfigVersion: 0 })) });
    expect(await old.fetchGhosts()).toEqual([]);
    expect(old.outdated).toBe(true);
    let url = '';
    const spy = new RankingClient({ base: BASE, fetch: async (input) => { url = String(input); return new Response('{}', { status: 500 }); } });
    expect(await spy.fetchGhosts({ n: 50, seed: -1 })).toBeNull();
    expect(url).toBe(`${BASE}/api/ghosts?n=${RANKING_LIMITS.ghostMax}&seed=4294967295`);
  });

  it('ゴースト：形の合わない記録・12種類にない動物は除き、版違い・読めない操作記録はコアに渡す', () => {
    const ok = { id: 1, rank: 1, animal: 'cat', score: 10, gates: 2, seed: 5, log: '', ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
    expect(isUsableGhost(ok)).toBe(true);
    expect(isUsableGhost({ ...ok, log: '2,5', extra: 1 })).toBe(true);
    expect(isUsableGhost({ ...ok, ver: { ...ok.ver, data: DATA_VERSION + 1 } })).toBe(true); // 版違いはコアが切り替える
    expect(isUsableGhost({ ...ok, log: '!!' })).toBe(true); // 読めない記録もコアが切り替える
    expect(isUsableGhost({ ...ok, ver: undefined })).toBe(false);
    expect(isUsableGhost({ ...ok, animal: 'dog' })).toBe(false);
    expect(isUsableGhost({ ...ok, log: null })).toBe(false);
    expect(isUsableGhost({ ...ok, seed: 2 ** 32 })).toBe(false);
    expect(isUsableGhost(null)).toBe(false);
  });

  it('Workers の入口は fetch を持つ', () => {
    expect(typeof worker.fetch).toBe('function');
  });
});

describe('端末内のランキング（LocalRanking）', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
  };

  it('自己ベストと同じキー・同じ条件で上位10件を残し、保存して読み直せる（動物つき）', () => {
    const kv = mem();
    const local = new LocalRanking(kv);
    const st = defaultSettings();
    st.animal = 'frog';
    const spec = makeSpec(st);
    expect(spec.bestKey).toBe(OFFICIAL_BEST_KEY);
    const sum = (score: number) => ({ score, gates: 10, level: 1 });
    expect(local.addPlay(spec, 'barrier', sum(500), 1)).toBe(1);
    expect(local.addPlay(spec, 'barrier', sum(800), 2)).toBe(1);
    expect(local.addPlay(spec, 'barrier', sum(500), 3)).toBe(3); // 同点は先の記録が上
    expect(local.addPlay(spec, 'quit', sum(9999), 4)).toBeNull(); // 途中でやめた
    expect(local.addPlay(respec(spec), 'barrier', sum(9999), 5)).toBeNull(); // 同じコースで再挑戦
    expect(local.addPlay(spec, 'barrier', sum(0), 6)).toBeNull();
    const dev = defaultSettings();
    dev.dev.enabled = true;
    expect(local.addPlay(makeSpec(dev), 'barrier', sum(9999), 7)).toBeNull(); // 開発者設定は入れない
    for (let i = 0; i < 12; i++) local.addPlay(spec, 'barrier', sum(100 + i), 10 + i);
    const top = local.top(spec.bestKey);
    expect(top).toHaveLength(RANKING_LIMITS.localTopSize);
    expect(top.map((e) => e.at).slice(0, 3)).toEqual([2, 1, 3]);
    expect(local.addPlay(spec, 'barrier', sum(1), 99)).toBeNull(); // 圏外

    expect(local.top(spec.bestKey)[0]).toEqual({ score: 800, gates: 10, level: 1, at: 2, animal: 'frog' });
    local.markSubmitted(spec.bestKey, 2, 'sheep'); // 登録で選び直した動物
    const again = new LocalRanking(kv);
    expect(again.top(spec.bestKey)[0]).toEqual({ score: 800, gates: 10, level: 1, at: 2, animal: 'sheep', submitted: true });
    expect(again.top(spec.bestKey)[1]).toMatchObject({ animal: 'frog' });
    expect(again.top(spec.bestKey)[1]!.submitted).toBeUndefined();
    again.clear();
    expect(new LocalRanking(kv).top(spec.bestKey)).toEqual([]);
  });

  it('壊れた保存データは空から', () => {
    const kv = mem();
    kv.setItem('kanji-run/ranking/v1', '{broken');
    expect(new LocalRanking(kv).top(OFFICIAL_BEST_KEY)).toEqual([]);
    kv.setItem('kanji-run/ranking/v1', JSON.stringify({ tops: { k: [{ score: 'x' }, { score: 5, gates: 1, level: 0, at: 1 }, { score: 4, gates: 1, level: 0, at: 2, animal: 'dog' }] }, lastName: 3 }));
    const l = new LocalRanking(kv);
    expect(l.top('k')).toEqual([{ score: 5, gates: 1, level: 0, at: 1 }]);
    // 以前の版（名前つき）の保存データは、名前を捨てて読む
    kv.setItem('kanji-run/ranking/v1', JSON.stringify({ v: 1, tops: { k: [{ score: 7, gates: 2, level: 0, at: 3, name: 'はなこ' }] }, lastName: 'はなこ' }));
    expect(new LocalRanking(kv).top('k')).toEqual([{ score: 7, gates: 2, level: 0, at: 3 }]);
  });

  it('保存できない環境でも動く', () => {
    const l = new LocalRanking(null);
    const spec = makeSpec(defaultSettings());
    expect(l.addPlay(spec, 'barrier', { score: 10, gates: 1, level: 0 }, 1)).toBe(1);
  });
});
