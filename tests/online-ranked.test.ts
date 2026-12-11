import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import type { GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog } from '../src/core/replay.ts';
import { replayVersus } from '../src/core/versus.ts';
import { courseFactory } from '../src/app/run.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { PROTOCOL_VERSION, type OnlineConfig } from '../src/online/config.ts';
import type { SeatTag, ServerMsg } from '../src/online/protocol.ts';
import { ONLINE_VERSION, onlineVersusSetup } from '../src/online/setup.ts';
import { rankingGhostSource } from '../server-online/src/index.ts';
import type { GhostSource } from '../server-online/src/room.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';
import { autoPlay, TestEnv, type TestClient } from './online-harness.ts';

/**
 * ランクマッチ（見知らぬ人との対戦。docs/online-design.md 12章）：待ち行列・時間切れでゴースト／CPU で埋める・席の中身を伏せる。
 */

/** ランキングの記録（一般向けの設定で人らしく遊んだもの） */
function record(seed: number, rank: number, animal = 'sheep'): GhostRecord {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
  playHumanLike(g, HUMANLIKES[rank % HUMANLIKES.length]!, seed, 20 * 60_000);
  const s = g.summary();
  return { id: 100 + rank, rank, animal, score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}

const RECORDS = [record(11, 1), record(22, 2, 'cat'), record(33, 3, 'fox')];

/** 記録を返すゴーストの取り先（呼ばれた引数を覚える） */
function source(recs: readonly unknown[] | null | 'reject' | 'hang'): GhostSource & { calls: [number, number | null][] } {
  const calls: [number, number | null][] = [];
  const f = ((n: number, seed: number | null) => {
    calls.push([n, seed]);
    if (recs === 'reject') return Promise.reject(new Error('down'));
    if (recs === 'hang') return new Promise(() => undefined);
    return Promise.resolve(recs);
  }) as GhostSource & { calls: [number, number | null][] };
  f.calls = calls;
  return f;
}

function rankedEnv(ghosts: GhostSource | undefined, cfg: Partial<OnlineConfig> = {}, seed = 777): TestEnv {
  return new TestEnv('0000', seed, cfg, { ranked: true, ghosts });
}

function msgs(tc: TestClient): ServerMsg[] {
  const out: ServerMsg[] = [];
  const orig = tc.c['handle' as keyof typeof tc.c] as unknown as (m: ServerMsg) => void;
  (tc.c as unknown as { handle: (m: ServerMsg) => void }).handle = (m: ServerMsg) => {
    out.push(m);
    orig.call(tc.c, m);
  };
  return out;
}

const kinds = (tags: readonly SeatTag[] | null) => (tags ? tags.map((t) => t.kind) : null);

describe('ランクマッチの待ち行列', () => {
  it('2人で並ぶと同じ部屋。待ち時間が過ぎると、足りない6席をゴースト（記録の件数まで）と CPU で埋めて始まる（rankedBotJoin atEnd：待ち中は人だけ）', async () => {
    const src = source(RECORDS);
    const env = rankedEnv(src, { rankedBotJoin: 'atEnd' });
    const a = env.client(50_000, 30);
    const b = env.client(90_000, 40);
    a.c.joinRanked('cat');
    await env.advance(1000);
    b.c.joinRanked(null);
    await env.advance(1000);
    expect(a.c.room?.mode).toBe('ranked');
    expect(a.c.room?.state).toBe('lobby');
    expect(b.c.room?.members.length).toBe(2);
    expect(a.c.room?.host).toBeNull();
    // 最初の人が入った時刻＋待ち時間で埋める（時刻合わせ済みなので残り時間が分かる）
    const left = a.c.fillLeft()!;
    expect(left).toBeGreaterThan(env.cfg.rankedWaitMs - 2500);
    expect(left).toBeLessThanOrEqual(env.cfg.rankedWaitMs);
    // ゴーストの記録は、最初の人が入ったときに対戦のシードつきで取りはじめる
    expect(src.calls).toEqual([[7, 777]]);
    expect(env.lobby!.list().length).toBe(1);
    await env.advance(env.cfg.rankedWaitMs);
    const sa = a.c.session!;
    const sb = b.c.session!;
    expect(sa).not.toBeNull();
    expect(sa.match.mode).toBe('ranked');
    expect(sa.match.players.length).toBe(8);
    expect((env.lobby!.list()[0] as unknown as { match: { seed: number } }).match.seed).toBe(777); // シードはサーバーの中だけ（対戦中は送らない。19章）
    expect(sa.match.id).toBe(sb.match.id);
    expect(sa.match.seats.filter((x) => x === -1).length).toBe(6);
    expect(sb.me).not.toBe(sa.me);
    // 対戦中は伏せる：席の中身は届かず、全員が同じ形（kind 'human'、名前・強さなし）
    expect(sa.tags).toBeNull();
    expect(sa.match.players.every((p) => p.kind === 'human' && p.name === null && p.level === null && p.bot === null)).toBe(true);
    // サーバーの中では 人2・ゴースト3・CPU3
    const room = env.lobby!.list()[0]!;
    const real = room.match!.v.players;
    expect(real.filter((p) => p.kind === 'human').length).toBe(2);
    expect(real.filter((p) => p.bot === 'ghost-mimic' || p.bot === 'ghost-replay').length).toBe(3);
    expect(real.filter((p) => p.bot === 'cpu').length).toBe(3);
  });

  it('8人そろえば待たずに始まる。次に来た人は新しい部屋で待つ', async () => {
    const env = rankedEnv(source(RECORDS));
    const cs = Array.from({ length: 9 }, (_, i) => env.client(10_000 * (i + 1), 30));
    for (const c of cs.slice(0, 8)) c.c.joinRanked(null);
    await env.advance(600);
    expect(cs.slice(0, 8).every((c) => c.c.session !== null)).toBe(true);
    const s = cs[0]!.c.session!;
    expect(s.match.seats.every((x) => x >= 0)).toBe(true);
    expect(new Set(cs.slice(0, 8).map((c) => c.c.session!.me)).size).toBe(8);
    cs[8]!.c.joinRanked(null);
    await env.advance(600);
    expect(env.lobby!.list().length).toBe(2);
    expect(cs[8]!.c.room?.state).toBe('lobby');
    expect(cs[8]!.c.room?.members.length).toBe(1);
  });

  it('待ち中のキャンセル：抜けた人は待ち行列から消え、誰もいなくなった部屋は閉じる', async () => {
    const env = rankedEnv(source(RECORDS));
    const a = env.client(50_000, 30);
    const b = env.client(90_000, 30);
    a.c.joinRanked(null);
    b.c.joinRanked(null);
    await env.advance(800);
    expect(a.c.room?.members.length).toBe(2);
    b.c.leave();
    await env.advance(300);
    expect(a.c.room?.members.length).toBe(1);
    expect(b.c.status).toBe('closed');
    a.c.leave();
    await env.advance(300);
    expect(env.lobby!.list().length).toBe(0);
    expect(env.lobby!.active).toBe(false);
    // キャンセルした人は対戦に入らない
    await env.advance(env.cfg.rankedWaitMs + 2000);
    expect(a.c.session).toBeNull();
  });

  it('待ち中に切れたままの人は、始めるときに外して席を埋める', async () => {
    const env = rankedEnv(source(RECORDS), { reconnectTries: 0, rankedBotJoin: 'atEnd' });
    const a = env.client(50_000, 30);
    const b = env.client(90_000, 30);
    a.c.joinRanked(null);
    b.c.joinRanked(null);
    await env.advance(800);
    env.dropSocket(b);
    await env.advance(env.cfg.rankedWaitMs);
    const s = a.c.session!;
    expect(s.match.seats.filter((x) => x >= 0).length).toBe(1);
    expect(s.match.players.length).toBe(8);
  });
});

describe('ゴーストで埋めて最後まで', () => {
  it('1人だけでも、ゴーストと CPU で埋まって最後まで走る。結果の直前に席の中身が届き、順位は再計算と一致', async () => {
    const env = rankedEnv(source(RECORDS));
    const a = env.client(50_000, 40);
    const seen = msgs(a);
    let revealed: SeatTag[] | null = null;
    let revealedBeforeEnd = false;
    a.c.on('reveal', (t) => (revealed = t));
    a.c.on('end', () => (revealedBeforeEnd = revealed !== null));
    a.c.joinRanked('cat');
    autoPlay(env, a, (g) => g === 12);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    const s = a.c.session!;
    expect(s.tags).toBeNull();
    for (let i = 0; i < 400 && !s.v.isOver(); i++) await env.advance(5000, 1000);
    await env.advance(1000);
    expect(s.v.isOver()).toBe(true);
    expect(revealedBeforeEnd).toBe(true);
    expect(kinds(s.tags)!.sort()).toEqual(['cpu', 'cpu', 'cpu', 'cpu', 'ghost', 'ghost', 'ghost', 'human']);
    expect(s.tagOf(s.me)?.kind).toBe('human');
    const ghosts = s.tags!.filter((t) => t.kind === 'ghost');
    expect(ghosts.map((t) => t.rank).sort()).toEqual([1, 2, 3]);
    expect(s.tags!.filter((t) => t.kind === 'cpu').every((t) => t.level !== null)).toBe(true);
    // 対戦中のスナップショットも伏せていた
    const snaps = seen.filter((m): m is Extract<ServerMsg, { type: 'snap' }> => m.type === 'snap');
    expect(snaps.length).toBeGreaterThan(10);
    expect(snaps.slice(0, -1).every((m) => m.views.every((v) => v.kind === 'human' && v.bot === null))).toBe(true);
    // 順位：画面＝サーバー＝再計算
    const room = env.lobby!.list()[0]!;
    expect(room.match!.verified).toBe(true);
    expect(s.v.standings()).toEqual(room.match!.v.standings());
    const r = replayVersus(onlineVersusSetup(room.match!.seed, room.match!.entries), [{ player: s.me, inputs: room.match!.inputsOf(s.me).map(({ t, lane }) => ({ t, lane })) }], room.match!.v.endedAt!);
    expect(r.standings()).toEqual(s.v.standings());
    // 結果からもう一度：新しい待ち行列に並ぶ
    a.c.again();
    await env.advance(600);
    expect(a.c.room?.state).toBe('lobby');
    expect(a.c.room?.code).not.toBe(room.code);
    expect(a.c.session).toBeNull();
  }, 60_000);

  it('ランキングのサーバーが止まっている（通信の失敗）・記録が0件なら、全部 CPU で埋めて始まる', async () => {
    for (const recs of ['reject', null, []] as const) {
      const env = rankedEnv(source(recs));
      const a = env.client(50_000, 30);
      a.c.joinRanked(null);
      await env.advance(env.cfg.rankedWaitMs + 1000);
      const room = env.lobby!.list()[0]!;
      expect(room.state).toBe('playing');
      const ps = room.match!.v.players;
      expect(ps.filter((p) => p.bot === 'cpu').length).toBe(7);
      // 強さは混ぜる（core が割り当てる）
      expect(new Set(ps.filter((p) => p.kind === 'cpu').map((p) => p.level)).size).toBeGreaterThan(1);
    }
  }, 60_000);

  it('記録の通信が返ってこなくても、打ち切りの時間を過ぎたら CPU で埋めて始まる', async () => {
    const env = rankedEnv(source('hang'));
    const a = env.client(50_000, 30);
    a.c.joinRanked(null);
    await env.advance(env.cfg.rankedWaitMs + 500);
    expect(a.c.session).toBeNull();
    await env.advance(env.cfg.ghostFetchTimeoutMs);
    expect(a.c.session).not.toBeNull();
    expect(env.lobby!.list()[0]!.match!.v.players.filter((p) => p.bot === 'cpu').length).toBe(7);
  });

  it('壊れた記録・版の違う記録は普通の CPU（ゴーストの席にはしない）', async () => {
    const bad = { ...RECORDS[0]!, id: 9, rank: 9, log: '!!!' };
    const old = { ...RECORDS[1]!, id: 8, rank: 8, ver: { rule: 0, data: 0, course: 0 }, score: RECORDS[1]!.score + 1 };
    const env = rankedEnv(source([bad, old, RECORDS[2]!, { junk: true }]));
    const a = env.client(50_000, 30);
    a.c.joinRanked(null);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    const ps = env.lobby!.list()[0]!.match!.v.players;
    expect(ps.filter((p) => p.bot?.startsWith('ghost')).length).toBe(1);
    expect(ps.filter((p) => p.bot === 'cpu').length).toBe(6);
  });
});

describe('人数合わせの席の見せ方（O-14、設定で切り替え）', () => {
  it("'always'：対戦の始めから席の中身を送る", async () => {
    const env = rankedEnv(source(RECORDS), { rankedBotDisplay: 'always' });
    const a = env.client(50_000, 30);
    a.c.joinRanked(null);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    const s = a.c.session!;
    expect(kinds(s.tags)!.filter((k) => k === 'ghost').length).toBe(3);
    expect(s.match.players.filter((p) => p.kind === 'cpu').length).toBe(7);
  });

  it("'never'：結果になっても明かさない", async () => {
    const env = rankedEnv(source(RECORDS), { rankedBotDisplay: 'never' });
    const a = env.client(50_000, 30);
    const seen = msgs(a);
    a.c.joinRanked(null);
    autoPlay(env, a, (g) => g === 3);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    const s = a.c.session!;
    for (let i = 0; i < 400 && !s.v.isOver(); i++) await env.advance(5000, 1000);
    expect(s.v.isOver()).toBe(true);
    expect(s.tags).toBeNull();
    expect(seen.some((m) => m.type === 'reveal')).toBe(false);
  }, 60_000);

  it('プライベートルームはいつも公開。ホストはゴーストを足せる（記録がなければ CPU）', async () => {
    const env = new TestEnv('1234', 5, {}, { ghosts: source(RECORDS) });
    const a = env.client(50_000, 30);
    const b = env.client(90_000, 30);
    await a.c.createRoom(null);
    await env.advance(300);
    b.c.joinRoom(env.room.code, null);
    await env.advance(300);
    a.c.addGhost();
    a.c.addGhost('ignored-id');
    await env.advance(500);
    expect(a.c.room?.members.map((m) => m.bot?.kind ?? m.kind)).toEqual(['human', 'human', 'ghost', 'ghost']);
    a.c.start();
    await env.advance(500);
    const s = b.c.session!;
    expect(s.match.mode).toBe('private');
    expect(kinds(s.tags)).toEqual(['human', 'human', 'ghost', 'ghost']);
    expect(s.tags!.slice(2).map((t) => t.rank)).toEqual([1, 2]);
  });
});

describe('ランクマッチの再接続', () => {
  it('対戦中に切れても、同じ鍵で同じ部屋の同じ席に戻る。知らない鍵は closed で断る', async () => {
    const env = rankedEnv(source(RECORDS));
    const a = env.client(50_000, 30);
    a.c.joinRanked(null);
    autoPlay(env, a, () => false);
    await env.advance(env.cfg.rankedWaitMs + 3000);
    const s = a.c.session!;
    const me = s.me;
    env.dropSocket(a);
    await env.advance(3000);
    expect(a.c.status).toBe('open');
    expect(a.c.session!.me).toBe(me);
    expect(a.c.session!.tags).toBeNull();
    expect(env.lobby!.list().length).toBe(1);

    // 試合の部屋に、鍵つきで来たのに、その人がいない
    const got: string[] = [];
    env.lobby!.list()[0]!.message(
      { send: (x) => got.push(x), close: () => undefined },
      JSON.stringify({ type: 'hello', proto: PROTOCOL_VERSION, ver: ONLINE_VERSION, animal: null, key: 'zzzzzzzzzzzz' }),
    );
    expect(got.join()).toContain('"closed"');
    expect(env.lobby!.list().length).toBe(1);
  });
});

describe('ゴーストの記録の取り先（ランキングのサーバー）', () => {
  it('GET /api/ghosts?n=&seed= を呼び、形の正しい記録だけを返す。cache 指定は外す。失敗・版違いは null／空', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const ok = (body: unknown) =>
      (async (url: RequestInfo | URL, init?: RequestInit) => {
        seen.push({ url: String(url), init });
        return new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch;
    const vers = { ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION };
    const src = rankingGhostSource('http://127.0.0.1:8789/', 3000, ok({ ghosts: [RECORDS[0], { bad: 1 }], ...vers }));
    const got = await src(7, 42);
    expect(got).toEqual([RECORDS[0]]);
    expect(seen[0]!.url).toBe('http://127.0.0.1:8789/api/ghosts?n=7&seed=42');
    expect(seen[0]!.init && 'cache' in seen[0]!.init).toBe(false);
    expect(await rankingGhostSource('http://x', 3000, ok({ ghosts: [RECORDS[0]], ...vers, ruleVersion: -1 }))(3, null)).toEqual([]);
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    expect(await rankingGhostSource('http://x', 3000, down)(3, null)).toBeNull();
    expect(await rankingGhostSource('', 3000, down)(3, null)).toBeNull();
  });
});
