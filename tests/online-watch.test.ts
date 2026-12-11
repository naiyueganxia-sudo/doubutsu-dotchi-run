import { describe, expect, it } from 'vitest';
import { parseClientMsg, type ErrorCode, type ServerMsg } from '../src/online/protocol.ts';
import { autoPlay, TestEnv, type TestClient } from './online-harness.ts';

/**
 * プライベートルームの観戦席（ユーザー「あとはプラべは観戦席も作る(10秒ずらしで)」。docs/online-design.md 15章）。
 * 走らずに見るだけの席。8人の走る枠に数えない。様子は脱落した人の観戦と同じく遅らせて届く。
 */

function errors(tc: TestClient): string[] {
  const out: string[] = [];
  tc.c.on('error', (code: ErrorCode | 'network') => out.push(code));
  return out;
}

function msgs(env: TestEnv, tc: TestClient): { lag: { t: number; serverNow: number }[]; lanes: number; snaps: number } {
  const out = { lag: [] as { t: number; serverNow: number }[], lanes: 0, snaps: 0 };
  const c = tc.c as unknown as { handle: (m: ServerMsg) => void };
  const orig = c.handle.bind(tc.c);
  c.handle = (m: ServerMsg) => {
    const mt = env.room.match;
    if (m.type === 'lag') out.lag.push({ t: m.t, serverNow: mt?.v.now ?? 0 });
    if (m.type === 'lanes' && !mt?.isOver()) out.lanes += m.add.length;
    if (m.type === 'snap') out.snaps += 1;
    orig(m);
  };
  return out;
}

/** ホスト a（走る）と、合言葉で入る人たち */
async function room(env: TestEnv, roles: ('play' | 'watch')[], hostRole: 'play' | 'watch' = 'play'): Promise<TestClient[]> {
  const host = env.client(50_000, 30);
  await host.c.createRoom(null, hostRole);
  env.sim.runUntil(env.sim.now + 300);
  const cs = [host];
  roles.forEach((r, i) => {
    const c = env.client(60_000 + 10_000 * i, 30 + i);
    c.c.joinRoom(env.room.code, null, r);
    cs.push(c);
  });
  env.sim.runUntil(env.sim.now + 1500);
  return cs;
}

describe('観戦席の入り方', () => {
  it('入るときに選べる。観戦席は走る枠（8人）に数えない。上限は maxWatchers', async () => {
    const env = new TestEnv('1234', 7, { maxWatchers: 2 });
    const [host, w1] = await room(env, ['watch']);
    expect(host!.c.room?.members.map((m) => m.role)).toEqual(['play', 'watch']);
    expect(w1!.c.role).toBe('watch');
    expect(host!.c.room?.maxWatchers).toBe(2);
    // 走る枠を bot で 8人まで埋めても、観戦席には入れる
    for (let i = 0; i < 7; i++) host!.c.addBot();
    env.sim.runUntil(env.sim.now + 300);
    const ef = errors(host!);
    host!.c.addBot();
    env.sim.runUntil(env.sim.now + 300);
    expect(ef).toEqual(['full']);
    const w2 = env.client(90_000, 30);
    w2.c.joinRoom(env.room.code, null, 'watch');
    env.sim.runUntil(env.sim.now + 500);
    expect(w2.c.role).toBe('watch');
    // 走る人として来た人は満員、観戦席も上限
    const p = env.client(91_000, 30);
    const ep = errors(p);
    p.c.joinRoom(env.room.code, null);
    const w3 = env.client(92_000, 30);
    const ew3 = errors(w3);
    w3.c.joinRoom(env.room.code, null, 'watch');
    env.sim.runUntil(env.sim.now + 500);
    expect(ep).toEqual(['full']);
    expect(ew3).toEqual(['full']);
    expect(host!.c.room?.members.filter((m) => m.role === 'watch').length).toBe(2);
  });

  it('待合室ではスタート前に切り替えられる。対戦中は切り替えられない。ホストも観戦に回れる', async () => {
    const env = new TestEnv();
    const [host, b] = await room(env, ['play']);
    host!.c.setRole('watch');
    env.sim.runUntil(env.sim.now + 300);
    expect(b!.c.room?.members.find((m) => m.id === host!.c.member)?.role).toBe('watch');
    expect(host!.c.isHost).toBe(true);
    host!.c.addBot();
    env.sim.runUntil(env.sim.now + 300);
    host!.c.start();
    env.sim.runUntil(env.sim.now + 500);
    expect(env.room.state).toBe('playing');
    // 席は走る人（b と bot）だけ。観戦席のホストには席がない
    expect(env.room.match!.v.players.length).toBe(2);
    expect(host!.c.session!.watching).toBe(true);
    expect(host!.c.session!.me).toBe(-1);
    expect(b!.c.session!.match.seats).not.toContain(host!.c.member);
    const eb = errors(b!);
    b!.c.setRole('watch');
    env.sim.runUntil(env.sim.now + 300);
    expect(eb).toEqual(['state']);
  });

  it('走る人が2人以上（bot を含む）なら始められる。人が全員観戦で bot だけの対戦を見るのもよい', async () => {
    const env = new TestEnv();
    const [host, w] = await room(env, ['watch'], 'watch');
    const e = errors(host!);
    host!.c.addBot();
    env.sim.runUntil(env.sim.now + 300);
    host!.c.start();
    env.sim.runUntil(env.sim.now + 300);
    expect(e).toEqual(['tooFew']);
    host!.c.addBot('strong');
    env.sim.runUntil(env.sim.now + 300);
    host!.c.start();
    env.sim.runUntil(env.sim.now + 500);
    expect(env.room.state).toBe('playing');
    for (let i = 0; i < 600 && env.room.state === 'playing'; i++) env.sim.runUntil(env.sim.now + 1000);
    expect(env.room.state).toBe('result');
    expect(env.room.match!.verified).toBe(true);
    const sw = w!.c.session!;
    expect(sw.v.isOver()).toBe(true);
    expect(sw.v.standings()).toEqual(env.room.match!.v.standings());
  }, 30_000);

  it('ランクマッチには観戦席はない', async () => {
    const env = new TestEnv('0000', 5, {}, { ranked: true });
    const w = env.client(50_000, 30);
    const e = errors(w);
    (w.c as unknown as { wantRole: string }).wantRole = 'watch';
    (w.c as unknown as { open: (m: string, c: string, a: null) => void }).open('ranked', 'ranked', null);
    await env.advance(500);
    expect(e).toEqual(['unsupported']);
  });

  it('通信の形：hello の role と、role の切り替え', () => {
    expect(parseClientMsg(JSON.stringify({ type: 'hello', proto: 1, ver: 'x', animal: null, role: 'watch' }))).toMatchObject({ role: 'watch' });
    expect(parseClientMsg(JSON.stringify({ type: 'hello', proto: 1, ver: 'x', animal: null, role: 'sit' }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: 'role', role: 'play' }))).toEqual({ type: 'role', role: 'play' });
    expect(parseClientMsg(JSON.stringify({ type: 'role', role: 1 }))).toBeNull();
  });
});

describe('観戦席に届く様子（脱落した人の観戦と同じ：10秒遅らせて、走っている人が通っていないゲートの手前で止める）', () => {
  it('対戦中は spectateDelayMs より前の様子だけ。判定レーンの知らせはない。入力は送れない。結果は同じものが届く', async () => {
    const env = new TestEnv();
    const [host, b, w] = await room(env, ['play', 'watch']);
    const mw = msgs(env, w!);
    host!.c.addBot('strong');
    env.sim.runUntil(env.sim.now + 300);
    host!.c.start();
    autoPlay(env, host!, (g) => g >= 8);
    autoPlay(env, b!, (g) => g >= 15);
    env.sim.runUntil(env.sim.now + 4000);
    const sw = w!.c.session!;
    expect(sw.watching).toBe(true);
    expect(sw.press(1, w!.base + env.sim.now)).toBe(false);
    const mt = env.room.match!;
    for (let i = 0; i < 600 && !mt.isOver(); i++) env.sim.runUntil(env.sim.now + 500);
    expect(mt.isOver()).toBe(true);
    expect(mw.lag.length).toBeGreaterThan(30);
    for (const { t, serverNow } of mw.lag) expect(t).toBeLessThanOrEqual(serverNow - env.cfg.spectateDelayMs);
    expect(mw.lanes).toBe(0);
    expect(mt.inputsOf(0).length + mt.inputsOf(1).length).toBeGreaterThan(0);
    // 終わっても遅らせた時刻が追いつくまで見られる → 追いついたら同じ結果
    env.sim.runUntil(env.sim.now + 200);
    expect(sw.v.lagging).toBe(true);
    for (let i = 0; i < 400 && sw.v.lagging; i++) {
      env.sim.runUntil(env.sim.now + 50);
      sw.frame(w!.base + env.sim.now);
    }
    expect(sw.v.lagging).toBe(false);
    expect(sw.v.standings()).toEqual(mt.v.standings());
    expect(sw.v.standings()).toEqual(host!.c.session!.v.standings());
  }, 30_000);

  it('観戦席の見た目：相手は真ん中を歩かない（本当の位置）。表示の遅れは spectateDelayMs＋renderDelayMs', async () => {
    const env = new TestEnv();
    const [host, w] = await room(env, ['watch']);
    host!.c.addBot('strong');
    host!.c.addBot('normal');
    env.sim.runUntil(env.sim.now + 300);
    host!.c.start();
    autoPlay(env, host!, (g) => g >= 25);
    env.sim.runUntil(env.sim.now + env.cfg.spectateDelayMs + 8000);
    const sw = w!.c.session!;
    expect(sw.v.lagging).toBe(true);
    expect(sw.v.displayLagMs()).toBe(env.cfg.spectateDelayMs + env.cfg.renderDelayMs);
    const xs: number[] = [];
    for (let i = 0; i < 300; i++) {
      env.sim.runUntil(env.sim.now + 50);
      sw.frame(w!.base + env.sim.now);
      const t = sw.clock.timeF;
      for (const p of sw.v.view(t)) if (p.state === 'run' || p.state === 'stop') xs.push(sw.v.laneX(sw.me, p.id, t)!);
    }
    expect(xs.length).toBeGreaterThan(300);
    expect(xs.filter((x) => x > 0.02 && x < 0.98).length / xs.length).toBeLessThan(0.15);
    expect(xs.some((x) => x === 0) && xs.some((x) => x === 1)).toBe(true);
  }, 30_000);
});

describe('途中から・もう一度', () => {
  it('対戦中に合言葉で入れるのは観戦席だけ（ホストが途中から見るのを許したとき）。入るとすぐ今の対戦が届き、遅らせた様子で見られる', async () => {
    const env = new TestEnv();
    const [host, b] = await room(env, ['play']);
    host!.c.allowWatchLate(true);
    host!.c.start();
    autoPlay(env, host!, () => false);
    autoPlay(env, b!, () => false);
    env.sim.runUntil(env.sim.now + 20_000);
    const p = env.client(70_000, 30);
    const ep = errors(p);
    p.c.joinRoom(env.room.code, null);
    const w = env.client(80_000, 30);
    w.c.joinRoom(env.room.code, null, 'watch');
    env.sim.runUntil(env.sim.now + 3000);
    expect(ep).toEqual(['playing']);
    expect(w.c.role).toBe('watch');
    const sw = w.c.session!;
    expect(sw).not.toBeNull();
    expect(sw.watching).toBe(true);
    expect(sw.gatesReceived).toBeGreaterThan(0); // 観戦席にも描くぶんのゲートが届く（シードは届かない。19章）
    expect(sw.v.lagging).toBe(true);
    sw.frame(w.base + env.sim.now); // 画面は毎フレーム呼ぶ（時計が進む）
    const t = sw.clock.timeF;
    expect(t).toBeGreaterThan(15_000);
    const v = sw.v.view(t);
    expect(v.length).toBe(2);
    // 遅らせた様子：サーバーの今より約10秒前の位置
    const live = env.room.match!.v.view(env.room.match!.v.now);
    expect(v[0]!.D).toBeLessThan(live[0]!.D - 2);
  }, 30_000);

  it('結果から「もう一度」でも観戦席のまま。結果のときに入った観戦席にも結果が届く', async () => {
    const env = new TestEnv();
    const [host, w] = await room(env, ['watch']);
    host!.c.addBot('weak');
    host!.c.allowWatchLate(true); // 結果のときに入るのも途中参加。許すのはスタート前だけ
    env.sim.runUntil(env.sim.now + 300);
    host!.c.start();
    autoPlay(env, host!, (g) => g >= 3);
    for (let i = 0; i < 600 && env.room.state !== 'result'; i++) env.sim.runUntil(env.sim.now + 1000);
    expect(env.room.state).toBe('result');
    const late = env.client(99_000, 30);
    late.c.joinRoom(env.room.code, null, 'watch');
    env.sim.runUntil(env.sim.now + 1000);
    expect(late.c.session?.v.isOver()).toBe(true);
    expect(late.c.session?.v.standings()).toEqual(env.room.match!.v.standings());
    host!.c.again();
    env.sim.runUntil(env.sim.now + 500);
    expect(env.room.state).toBe('lobby');
    expect(host!.c.room?.members.map((m) => `${m.kind}:${m.role}`)).toEqual(['human:play', 'human:watch', 'bot:play', 'human:watch']);
    expect(w!.c.role).toBe('watch');
  }, 30_000);
});
