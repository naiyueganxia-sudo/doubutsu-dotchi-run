import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defaultOnlineConfig, PROTOCOL_VERSION, type OnlineConfig } from '../src/online/config.ts';
import type { ErrorCode, ServerMsg } from '../src/online/protocol.ts';
import { ONLINE_VERSION } from '../src/online/setup.ts';
import { GuardCore } from '../server-online/src/guard.ts';
import { RankedLobby } from '../server-online/src/ranked.ts';
import { guardLimits, handleRequest, turnstileVerifier, type DurableObjectNamespace } from '../server-online/src/index.ts';
import { checkDeviceKey, checkTicket, hmacHex, makeDeviceKey, makeTicket, sha256 } from '../server-online/src/sign.ts';
import { autoPlay, memoryDevice, TestEnv, type TestClient, type TestEnvOptions } from './online-harness.ts';

/**
 * 公開前の対策（docs/online-design.md 16章。ユーザー決定「①〜④を先に進める」2026-12-08）：
 * ① ランクマッチは受付と試合ごとの部屋に分ける ② 合言葉の間違いの回数制限・締め切り・観戦の途中参加はホストが許したときだけ
 * ③ 入力時刻の幅を人ごとに ④ 接続元ごとの回数制限・1端末1席・名前なしの端末の鍵・Turnstile
 */

function errors(tc: TestClient): string[] {
  const out: string[] = [];
  tc.c.on('error', (code: ErrorCode | 'network') => out.push(code));
  return out;
}

const hello = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'hello', proto: PROTOCOL_VERSION, ver: ONLINE_VERSION, animal: null, ...extra });

function sink(): { got: ServerMsg[]; conn: { send(s: string): void; close(): void; ip: string } } {
  const got: ServerMsg[] = [];
  return { got, conn: { send: (s) => got.push(JSON.parse(s) as ServerMsg), close: () => undefined, ip: '10.9.9.9' } };
}

describe('署名（端末の鍵・入る券）', () => {
  it('SHA-256・HMAC は node の crypto と同じ', () => {
    for (const n of [0, 1, 55, 56, 64, 65, 200]) {
      const d = new Uint8Array(n).map((_, i) => (i * 31) & 255);
      expect(Buffer.from(sha256(d)).toString('hex')).toBe(createHash('sha256').update(d).digest('hex'));
    }
    for (const [k, m] of [['', ''], ['key', 'msg'], ['k'.repeat(100), 'あいう'.repeat(50)]] as const) expect(hmacHex(k, m)).toBe(createHmac('sha256', k).update(m).digest('hex'));
  });

  it('端末の鍵は同じ秘密の値でだけ通る。券はその部屋あて・期限内・署名が合うときだけ', () => {
    const dk = makeDeviceKey('s', 'abc12345');
    expect(checkDeviceKey('s', dk)).toBe('abc12345');
    expect(checkDeviceKey('t', dk)).toBeNull();
    expect(checkDeviceKey('s', dk.replace('abc12345', 'abc12346'))).toBeNull();
    expect(checkDeviceKey('', dk)).toBeNull();
    const t = makeTicket('s', 'rA1', 'abc12345', 10_000);
    expect(checkTicket('s', t, 'rA1', 9_999)).toBe('abc12345');
    expect(checkTicket('s', t, 'rA1', 10_001)).toBeNull(); // 期限切れ
    expect(checkTicket('s', t, 'rB2', 9_999)).toBeNull(); // ほかの部屋
    expect(checkTicket('x', t, 'rA1', 9_999)).toBeNull();
    expect(checkTicket('s', t.replace('.abc12345.', '.abc12399.'), 'rA1', 9_999)).toBeNull(); // 端末を書き換えた
  });
});

describe('接続元（IP）ごとの回数制限（GuardCore）', () => {
  const lim = defaultOnlineConfig();
  it('1分あたりの回数を超えたら断り、窓が過ぎたら戻る', () => {
    const g = new GuardCore();
    for (let i = 0; i < lim.ipCreatePerMin; i++) expect(g.check('create', lim, 1000 + i).ok).toBe(true);
    const r = g.check('create', lim, 2000);
    expect(r.ok).toBe(false);
    expect(r.retryMs).toBeGreaterThan(55_000);
    expect(g.check('join', lim, 2000).ok).toBe(true); // 種類ごとに数える
    expect(g.check('create', lim, 61_001).ok).toBe(true);
  });

  it('合言葉の間違いが codeFailPerMin を超えたら codeFailBlockMs のあいだ部屋に入れない（作る・並ぶはできる）', () => {
    const g = new GuardCore();
    for (let i = 0; i < lim.codeFailPerMin; i++) g.codeFail(lim, 1000);
    expect(g.check('join', lim, 1000).ok).toBe(true);
    g.codeFail(lim, 1000);
    const r = g.check('join', lim, 2000);
    expect(r.ok).toBe(false);
    expect(r.retryMs).toBe(lim.codeFailBlockMs - 1000);
    expect(g.check('queue', lim, 2000).ok).toBe(true);
    expect(g.check('join', lim, 1000 + lim.codeFailBlockMs).ok).toBe(true);
    expect(g.idle(1000 + lim.codeFailBlockMs + 60_000)).toBe(true);
  });

  it('つなぐ前に Worker が Guard に聞き、断られたら部屋を作らない（429）。開発者画面の値は ALLOW_DEV_PREFS のときだけ', async () => {
    const calls: { name: string; body: unknown }[] = [];
    const guard: DurableObjectNamespace = {
      idFromName: (name) => ({ toString: () => name }),
      get: (id) => ({
        fetch: async (req: Request | string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? (await (req as Request).text())));
          calls.push({ name: id.toString(), body });
          return new Response(JSON.stringify({ ok: false, retryMs: 5000 }));
        },
      }),
    };
    const rooms: DurableObjectNamespace = { idFromName: (n) => ({ toString: () => n }), get: () => ({ fetch: async () => new Response('x', { status: 500 }) }) };
    const res = await handleRequest(
      new Request('http://127.0.0.1:8795/api/online/rooms?dev=' + encodeURIComponent(JSON.stringify({ ipCreatePerMin: 3 })), {
        method: 'POST',
        headers: { Origin: 'http://localhost:5173', 'CF-Connecting-IP': '203.0.113.5' },
      }),
      { ROOMS: rooms, GUARD: guard },
    );
    expect(res.status).toBe(429);
    expect(calls[0]!.name).toBe('ip:203.0.113.5');
    expect(calls[0]!.body).toMatchObject({ op: 'check', kind: 'create', lim: { ipCreatePerMin: 10 } }); // ALLOW_DEV_PREFS なし → 既定
    const u = new URL('http://x/?dev=' + encodeURIComponent(JSON.stringify({ ipCreatePerMin: 3, codeFailPerMin: 2, bogus: 1 })));
    expect(guardLimits(u, { ROOMS: rooms, ALLOW_DEV_PREFS: '1' })).toMatchObject({ ipCreatePerMin: 3, codeFailPerMin: 2, ipJoinPerMin: 60 });
    expect(guardLimits(u, { ROOMS: rooms })).toMatchObject({ ipCreatePerMin: 10, codeFailPerMin: 10 });
  });
});

describe('Turnstile の確かめ（siteverify）', () => {
  it('秘密のキー・答え・接続元を JSON で送り、success が true のときだけ通す。秘密のキーがなければ確かめない', async () => {
    const seen: { url: string; body: Record<string, string> }[] = [];
    const v = turnstileVerifier('1x0000000000000000000000000000000AA', 1000, (async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body)) as Record<string, string>;
      seen.push({ url: String(url), body });
      return new Response(JSON.stringify({ success: body.response === 'XXXX.DUMMY.TOKEN.XXXX' }));
    }) as typeof fetch)!;
    expect(await v('XXXX.DUMMY.TOKEN.XXXX', '203.0.113.5')).toBe(true);
    expect(await v('other', null)).toBe(false);
    expect(seen[0]).toEqual({ url: 'https://challenges.cloudflare.com/turnstile/v0/siteverify', body: { secret: '1x0000000000000000000000000000000AA', response: 'XXXX.DUMMY.TOKEN.XXXX', remoteip: '203.0.113.5' } });
    expect(seen[1]!.body.remoteip).toBeUndefined();
    const broken = turnstileVerifier('s', 1000, (async () => {
      throw new Error('down');
    }) as typeof fetch)!;
    expect(await broken('t', null)).toBe(false);
    expect(turnstileVerifier('', 1000)).toBeUndefined();
  });
});

function rankedEnv(cfg: Partial<OnlineConfig> = {}, opts: TestEnvOptions = {}): TestEnv {
  return new TestEnv('0000', 77, cfg, { ranked: true, ...opts });
}

describe('① ランクマッチは受付と試合ごとの部屋に分ける（Q-52）', () => {
  it('受付は部屋と券を渡すだけ。2人は同じ試合の部屋に入り、始まったら次の人は新しい部屋', async () => {
    const env = rankedEnv();
    const [a, b, c] = [env.client(10_000, 30), env.client(20_000, 40), env.client(30_000, 50)];
    a.c.joinRanked(null);
    b.c.joinRanked(null);
    await env.advance(1000);
    expect(a.c.code).toBe(b.c.code);
    expect(a.c.code).toMatch(/^r[0-9A-Za-z]+$/);
    expect(a.sockets.map((s) => s.url.replace(/rooms\/r[0-9A-Za-z]+\//, 'rooms/R/'))).toEqual(['ws://test/api/online/ranked/ws', 'ws://test/api/online/ranked/rooms/R/ws']);
    const first = env.lobby!.core.fillingRoom;
    expect(first).toBe(a.c.code);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    expect(a.c.session).not.toBeNull();
    expect(env.lobby!.core.fillingRoom).toBeNull(); // 始まった部屋は受付から外れる
    c.c.joinRanked(null);
    await env.advance(1000);
    expect(c.c.code).not.toBe(a.c.code);
    expect(env.lobby!.list().length).toBe(2);
  });

  it('受付が休んで起き直しても、保存した「人を集めている部屋」に次の人を入れる（始まったら消す）', () => {
    const saved: (string | null)[] = [];
    const mk = () => new RankedLobby(defaultOnlineConfig(), { now: () => 1000, randomKey: () => `k${Math.random().toString(36).slice(2, 12)}`, secret: 's', saveFilling: (r) => saved.push(r) });
    const l1 = mk();
    const s1 = sink();
    l1.message(s1.conn, hello());
    const room = (s1.got[0] as Extract<ServerMsg, { type: 'goto' }>).room;
    expect(saved).toEqual([room]);
    const l2 = mk(); // 休んで起き直した
    l2.restore(saved.at(-1)!);
    const s2 = sink();
    l2.message(s2.conn, hello());
    expect((s2.got[0] as Extract<ServerMsg, { type: 'goto' }>).room).toBe(room);
    l2.closed(room);
    expect(saved).toEqual([room, null]);
  });

  it('券がない・ほかの部屋あて・期限切れの券では試合の部屋に入れない（ticket）', async () => {
    const env = rankedEnv();
    const a = env.client(10_000, 30);
    a.c.joinRanked(null);
    await env.advance(1000);
    const room = env.lobby!.list()[0]!;
    const s1 = sink();
    room.message(s1.conn, hello());
    const s2 = sink();
    room.message(s2.conn, hello({ ticket: makeTicket('test-secret', 'rOther', 'dev12345', 9e15) }));
    const s3 = sink();
    room.message(s3.conn, hello({ ticket: makeTicket('test-secret', room.code, 'dev12345', 1) }));
    const s4 = sink();
    room.message(s4.conn, hello({ ticket: makeTicket('test-secret', room.code, 'dev12345', 9e15) }));
    for (const s of [s1, s2, s3]) expect(s.got.map((m) => (m.type === 'error' ? m.code : m.type))).toEqual(['ticket']);
    expect(s4.got[0]!.type).toBe('welcome');
  });

  it('受付から行った部屋がもう始まっていたら、受付に戻って新しい部屋に入る', async () => {
    const env = rankedEnv();
    const cs = Array.from({ length: 9 }, (_, i) => env.client(10_000 * (i + 1), 30));
    const e9 = errors(cs[8]!);
    for (const c of cs) c.c.joinRanked(null);
    await env.advance(2000);
    expect(cs[0]!.c.session).not.toBeNull(); // 8人そろって始まった
    expect(cs[8]!.c.session).toBeNull();
    expect(cs[8]!.c.room?.state).toBe('lobby');
    expect(cs[8]!.c.code).not.toBe(cs[0]!.c.code);
    expect(e9).toEqual([]); // 戻ってやり直したので、画面にはエラーを出さない
    expect(cs[8]!.sockets.length).toBe(4); // 受付 → 部屋（始まっていた）→ 受付 → 新しい部屋
  });
});

describe('② 合言葉の総当たり対策・締め切り（Q-49）', () => {
  it('ない部屋の合言葉は、その接続元を Guard に知らせる', () => {
    const env = new TestEnv('5555');
    const x = env.client(10_000, 30, undefined, { ip: '198.51.100.7' });
    const ex = errors(x);
    x.c.joinRoom('5555', null);
    env.sim.runUntil(env.sim.now + 500);
    expect(ex).toEqual(['notFound']);
    expect(env.codeFails).toEqual(['198.51.100.7']);
  });

  it('ホストが締めると新しい人は入れない（locked）。切れた人は戻れる。開けると入れる。ホストでない人は締められない', async () => {
    const env = new TestEnv('6161');
    const host = env.client(10_000, 30);
    await host.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    const b = env.client(20_000, 30);
    b.c.joinRoom('6161', null);
    env.sim.runUntil(env.sim.now + 500);
    const eb = errors(b);
    b.c.lock(true);
    env.sim.runUntil(env.sim.now + 300);
    expect(eb).toEqual(['notHost']);
    host.c.lock(true);
    env.sim.runUntil(env.sim.now + 300);
    expect(b.c.room?.locked).toBe(true);
    const c = env.client(30_000, 30);
    const ec = errors(c);
    c.c.joinRoom('6161', null, 'watch');
    env.sim.runUntil(env.sim.now + 500);
    expect(ec).toEqual(['locked']);
    env.dropSocket(b);
    env.sim.runUntil(env.sim.now + 3000);
    expect(b.c.status).toBe('open'); // 鍵での再接続はできる
    host.c.lock(false);
    env.sim.runUntil(env.sim.now + 300);
    const d = env.client(40_000, 30);
    d.c.joinRoom('6161', null);
    env.sim.runUntil(env.sim.now + 500);
    expect(d.c.status).toBe('open');
    expect(env.room.info().members.length).toBe(3);
  });

  it('観戦の途中参加は、ホストが許したときだけ（既定は許さない：watchLate）。切り替えはスタート前だけ', async () => {
    const env = new TestEnv('6262');
    const host = env.client(10_000, 30);
    await host.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    host.c.addBot('weak');
    env.sim.runUntil(env.sim.now + 300);
    expect(host.c.room?.watchLate).toBe(false);
    host.c.start();
    autoPlay(env, host, () => false);
    env.sim.runUntil(env.sim.now + 6000);
    const w = env.client(20_000, 30);
    const ew = errors(w);
    w.c.joinRoom('6262', null, 'watch');
    env.sim.runUntil(env.sim.now + 500);
    expect(ew).toEqual(['watchLate']);
    // 対戦中は切り替えられない（スタート前だけ。ユーザー決定 2026-12-08）
    const eh = errors(host);
    host.c.allowWatchLate(true);
    env.sim.runUntil(env.sim.now + 300);
    expect(eh).toEqual(['state']);
    expect(host.c.room?.watchLate).toBe(false);
    // スタート前に許しておけば、対戦中に観戦席で入れる
    const env2 = new TestEnv('6464');
    const h2 = env2.client(10_000, 30);
    await h2.c.createRoom(null);
    env2.sim.runUntil(env2.sim.now + 300);
    h2.c.addBot('weak');
    h2.c.allowWatchLate(true);
    env2.sim.runUntil(env2.sim.now + 300);
    expect(h2.c.room?.watchLate).toBe(true);
    h2.c.start();
    autoPlay(env2, h2, () => false);
    env2.sim.runUntil(env2.sim.now + 6000);
    const w2 = env2.client(30_000, 30);
    w2.c.joinRoom('6464', null, 'watch');
    env2.sim.runUntil(env2.sim.now + 800);
    expect(w2.c.session?.watching).toBe(true);
  });

  it('開発者画面の値（ALLOW_DEV_PREFS）で、作った部屋の観戦の途中参加を最初から許しておける', async () => {
    const env = new TestEnv('6363', 1, {}, { allowDev: true });
    const host = env.client(10_000, 30, { watchLateDefault: true });
    await host.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 500);
    expect(host.c.room?.watchLate).toBe(true);
  });
});

describe('③ 入力時刻の幅を人ごとに（Q-53①）', () => {
  async function pair(cfg: Partial<OnlineConfig> = {}) {
    const env = new TestEnv('7070', 4242, cfg);
    const a = env.client(10_000, 40);
    await a.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    a.c.addBot('weak');
    env.sim.runUntil(env.sim.now + 6000); // 往復時間を何回か計る
    return { env, a };
  }

  it('サーバーが往復時間を計り、幅 = 往復の最大÷2 ＋ inputSlackMs（片道40ms → 90ms）。fixed なら graceMs', async () => {
    const { env, a } = await pair();
    expect(env.room.inputWindowOf(a.c.member!)).toBe(40 + env.cfg.inputSlackMs);
    const f = await pair({ inputWindow: 'fixed' });
    expect(f.env.room.inputWindowOf(f.a.c.member!)).toBe(env.cfg.graceMs);
  });

  it('幅より前の時刻を言ってきた入力は「今 − 幅」に寄せる（250ms ではなく 90ms までしかさかのぼれない）', async () => {
    const { env, a } = await pair();
    a.c.start();
    env.sim.runUntil(env.sim.now + env.cfg.countdownMs + 3000);
    const mt = env.room.match!;
    const now = 1_000_000 + env.sim.now;
    const claimed = mt.matchTime(now) - 200;
    env.room.message((a.sockets.at(-1) as unknown as { conn: never }).conn, JSON.stringify({ type: 'input', seq: 50, t: claimed, lane: 1 }));
    env.sim.runUntil(env.sim.now + 400); // 確定時刻まで進める
    const got = mt.inputsOf(0).find((x) => x.seq === 50)!;
    expect(got.t).toBe(mt.matchTime(now) - 90);
  });

  it('まじめな人（片道40ms）は、人ごとの幅でも入力が寄せられず、外さずに走れる', async () => {
    const { env, a } = await pair();
    let adjusted = 0;
    const c = a.c as unknown as { handle: (m: ServerMsg) => void };
    const orig = c.handle.bind(a.c);
    c.handle = (m: ServerMsg) => {
      if (m.type === 'adjust') adjusted += 1;
      orig(m);
    };
    a.c.start();
    autoPlay(env, a, () => false);
    env.sim.runUntil(env.sim.now + 60_000);
    expect(adjusted).toBe(0);
    expect(a.c.session!.game.stats.length).toBeGreaterThan(10);
    expect(a.c.session!.game.stats.every((s) => s.correct)).toBe(true);
  });
});

describe('④ 端末の鍵・1端末1席・Turnstile（Q-53③④）', () => {
  it('受付が端末の鍵を出してブラウザが覚える。次に並ぶときは同じ鍵を使う', async () => {
    const env = rankedEnv();
    const dev = memoryDevice();
    const a = env.client(10_000, 30, undefined, { device: dev });
    a.c.joinRanked(null);
    await env.advance(1000);
    const k1 = dev.key;
    expect(k1).toMatch(/^d1\./);
    a.c.leave();
    await env.advance(500);
    a.c.joinRanked(null);
    await env.advance(1000);
    expect(dev.key).toBe(k1);
  });

  it('同じ端末（同じ鍵）の2つめのタブは同じ待ち行列に入れない（otherTab）。前のタブが切れたまま（読み込み直し）なら入れ替わる', async () => {
    const env = rankedEnv();
    const dev = memoryDevice();
    const a = env.client(10_000, 30, undefined, { device: dev });
    a.c.joinRanked(null);
    await env.advance(1000);
    const b = env.client(20_000, 30, undefined, { device: dev });
    const eb = errors(b);
    b.c.joinRanked(null);
    await env.advance(1000);
    expect(eb).toEqual(['otherTab']);
    expect(env.lobby!.list()[0]!.humanCount()).toBe(1);
    // 別の端末なら入れる
    const c = env.client(30_000, 30);
    c.c.joinRanked(null);
    await env.advance(1000);
    expect(env.lobby!.list()[0]!.humanCount()).toBe(2);
    // a が切れたまま（読み込み直した）→ 同じ端末の新しいタブが入れ替わる
    a.sockets.at(-1)!.drop();
    a.c.leave();
    const d = env.client(40_000, 30, undefined, { device: dev });
    const ed = errors(d);
    d.c.joinRanked(null);
    await env.advance(1000);
    expect(ed).toEqual([]);
    expect(env.lobby!.list()[0]!.humanCount()).toBe(2);
  });

  it("Turnstile（turnstile 'always'）：答えがない・確かめに通らないと並べない（human）。通れば並べる。確かめには接続元も渡す", async () => {
    const seen: [string, string | null][] = [];
    const env = rankedEnv({}, { verifyHuman: async (t, ip) => (seen.push([t, ip]), t === 'good') });
    const none = env.client(10_000, 30);
    const en = errors(none);
    none.c.joinRanked(null);
    const bad = env.client(20_000, 30, undefined, { human: async () => 'bad' });
    const eb = errors(bad);
    bad.c.joinRanked(null);
    const ok = env.client(30_000, 30, undefined, { human: async () => 'good', ip: '192.0.2.1' });
    ok.c.joinRanked(null);
    await env.advance(3000); // 確かめ（Promise）の続きは advance の刻みごとに流れる
    expect(en).toEqual(['human']);
    expect(eb).toEqual(['human']);
    expect(ok.c.status).toBe('open');
    expect(ok.c.room?.mode).toBe('ranked');
    expect(seen).toContainEqual(['good', '192.0.2.1']);
  });

  it("turnstile 'newDevice'（開発者画面の値）：鍵を持っている端末は確かめない。並ぶたびに答えを作り直す（1回しか使えない）", async () => {
    let asked = 0;
    const env = rankedEnv({}, { allowDev: true, verifyHuman: async (t) => t.startsWith('tok') });
    const dev = memoryDevice();
    const a = env.client(10_000, 30, { turnstile: 'newDevice' }, { device: dev, human: async () => `tok${++asked}` });
    a.c.joinRanked(null);
    await env.advance(3000);
    expect(a.c.status).toBe('open');
    a.c.leave();
    await env.advance(300);
    const env2Seen: string[] = [];
    (env.lobby!.core as unknown as { deps: { verifyHuman: (t: string) => Promise<boolean> } }).deps.verifyHuman = async (t: string) => (env2Seen.push(t), false);
    a.c.joinRanked(null);
    await env.advance(3000);
    expect(a.c.status).toBe('open'); // 鍵があるので確かめない
    expect(env2Seen).toEqual([]);
    expect(asked).toBe(2); // 答えは並ぶたびに作る
  });
});
