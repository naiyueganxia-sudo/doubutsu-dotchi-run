import { describe, expect, it } from 'vitest';
import type { OnlineConfig } from '../src/online/config.ts';
import type { ServerMsg } from '../src/online/protocol.ts';
import { autoPlay, TestEnv, type TestClient } from './online-harness.ts';

/**
 * 遅らせた観戦（ユーザー案「10秒遅れぐらいで観戦するとか？」。docs/online-design.md 14章）と、
 * ランクマッチの待ち時間の延長（ユーザー「対戦の待ち時間短い、その時間で複数人入ってこれない」→ 決定「30秒未満になってから増えた場合に10秒追加」）。
 */

type Lag = Extract<ServerMsg, { type: 'lag' }>;

/** 届いたメッセージを、届いたときのサーバーの対戦の時刻つきで覚える */
function watch(env: TestEnv, tc: TestClient): { lag: { m: Lag; serverNow: number; at: number }[]; lanes: number; maxGate: number } {
  const out = { lag: [] as { m: Lag; serverNow: number; at: number }[], lanes: 0, maxGate: -1 };
  const c = tc.c as unknown as { handle: (m: ServerMsg) => void };
  const orig = c.handle.bind(tc.c);
  c.handle = (m: ServerMsg) => {
    const mt = env.lobby ? env.lobby.list()[0]?.match : env.room.match;
    if (m.type === 'lag') out.lag.push({ m, serverNow: mt?.v.now ?? 0, at: env.sim.now });
    if (m.type === 'lanes' && !mt?.isOver()) {
      out.lanes += m.add.length;
      for (const [, g] of m.add) out.maxGate = Math.max(out.maxGate, g);
    }
    orig(m);
  };
  return out;
}

/** プライベートルーム：人2＋強い bot 3。a はすぐ脱落、b は bMiss のゲートで外す（停止が重なって遅れる） */
async function privateMatch(cfg: Partial<OnlineConfig>, bMiss: (g: number) => boolean, devA?: Parameters<TestEnv['client']>[2], allowDev = false) {
  const env = new TestEnv('1234', 4242, cfg, { allowDev });
  const a = env.client(50_000, 30, devA);
  const b = env.client(90_000, 40);
  const wa = watch(env, a);
  const wb = watch(env, b);
  await a.c.createRoom(null);
  env.sim.runUntil(env.sim.now + 300);
  b.c.joinRoom(env.room.code, null);
  env.sim.runUntil(env.sim.now + 1500);
  for (let i = 0; i < 3; i++) a.c.addBot('strong');
  env.sim.runUntil(env.sim.now + 300);
  a.c.start();
  autoPlay(env, a, (g) => g >= 2);
  autoPlay(env, b, bMiss);
  env.sim.runUntil(env.sim.now + 4000);
  return { env, a, b, wa, wb };
}

describe("観戦を遅らせる（laneShowOut 'delayed'、既定）", () => {
  it('脱落した人には、spectateDelayMs より前の様子だけが届く。判定レーンの知らせは届かない。表示も約10秒遅れ', async () => {
    const { env, a, wa } = await privateMatch({}, () => false);
    const mt = env.room.match!;
    const s = a.c.session!;
    for (let i = 0; i < 200 && !mt.isOver(); i++) env.sim.runUntil(env.sim.now + 500);
    expect(wa.lag.length).toBeGreaterThan(50);
    for (const { m, serverNow } of wa.lag) {
      expect(m.t).toBeLessThanOrEqual(serverNow - env.cfg.spectateDelayMs);
      expect(m.delay).toBe(env.cfg.spectateDelayMs);
      expect(m.x[s.me]).toBeNull();
      for (const [seat, x] of m.x.entries()) if (seat !== s.me) expect(x).toBeGreaterThanOrEqual(0);
    }
    // 判定レーンの知らせは、走っていた間（'passed'）の、自分が通ったゲートより前のぶんだけ
    expect(wa.maxGate).toBeLessThan(s.game.stats.length);
  }, 30_000);

  it('観戦中の見た目：表示の遅れは spectateDelayMs＋renderDelayMs、相手は真ん中を歩かない、脱落は遅らせた時刻に来てから出る', async () => {
    const { env, a } = await privateMatch({}, () => false);
    const s = a.c.session!;
    while (!s.game.isOver()) env.sim.runUntil(env.sim.now + 500);
    env.sim.runUntil(env.sim.now + env.cfg.spectateDelayMs + 2000);
    expect(s.v.lagging).toBe(true);
    expect(s.v.displayLagMs()).toBe(env.cfg.spectateDelayMs + env.cfg.renderDelayMs);
    const xs: number[] = [];
    for (let i = 0; i < 600 && !s.v.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 50);
      const t = s.clock.timeF;
      const view = s.v.view(t);
      for (const p of view) {
        if (p.id === s.me) continue;
        // サーバーではもう脱落していても、遅らせた時刻に来るまでは走っている
        if (p.state === 'out') expect(p.endedAt === null || p.endedAt <= t - s.v.displayLagMs() + 1 || p.rank !== null).toBe(true);
        if (p.state === 'run' || p.state === 'stop') xs.push(s.v.laneX(s.me, p.id, t)!);
      }
    }
    expect(xs.length).toBeGreaterThan(300);
    expect(xs.filter((x) => x > 0.02 && x < 0.98).length / xs.length).toBeLessThan(0.15);
    expect(xs.some((x) => x === 0) && xs.some((x) => x === 1)).toBe(true);
  }, 30_000);

  it('人の席の横位置は本当の位置（受け付けた入力でたどる）。laneStyle judged なら判定レーンからの近似', async () => {
    const { env, b, wb } = await privateMatch({ laneShowRunning: 'delayed', laneStyle: 'real' }, () => false);
    const mt = env.room.match!;
    for (let i = 0; i < 40; i++) env.sim.runUntil(env.sim.now + 500);
    // b（走っている・遅らせた様子）から見た a（人）の横位置 = a の入力でたどった本当の位置（a は脱落済みなので止めない）
    const sb = b.c.session!;
    const aSeat = 1 - sb.me;
    // b がずっと先まで進んだあと（a の判定済みゲートより b のほうが多い＝止めない）の様子で比べる
    const checked = wb.lag.filter(({ m }) => m.t > 4000).slice(0, 30);
    expect(checked.length).toBeGreaterThan(10);
    for (const { m } of checked) expect(m.x[aSeat]).toBeCloseTo(mt.realX(aSeat, m.t)!, 3);
  }, 30_000);
});

describe('対戦が終わっても、遅らせた観戦は最後まで見られる（画面担当の依頼 14.6 ③）', () => {
  /** 届いたメッセージの種類の順番 */
  function order(tc: TestClient): string[] {
    const out: string[] = [];
    const c = tc.c as unknown as { handle: (m: ServerMsg) => void };
    const orig = c.handle.bind(tc.c);
    c.handle = (m: ServerMsg) => {
      if (m.type === 'lagTail') out.push(`lagTail:${m.snaps.length}`);
      if (m.type === 'ev' && m.events.some((e) => e.type === 'end')) out.push('end');
      orig(m);
    };
    return out;
  }

  it('end より先に残りの様子が届き、遅らせた時刻が終わりに追いつくまで lagging が続く（相手は進み続ける）。追いついたら最後の様子', async () => {
    const { env, a } = await privateMatch({}, (g) => g >= 12);
    const seen = order(a);
    const s = a.c.session!;
    const mt = env.room.match!;
    for (let i = 0; i < 3000 && !mt.isOver(); i++) env.sim.runUntil(env.sim.now + 200);
    expect(mt.isOver()).toBe(true);
    env.sim.runUntil(env.sim.now + 200);
    const tail = seen.findIndex((x) => x.startsWith('lagTail'));
    expect(tail).toBeGreaterThanOrEqual(0);
    expect(tail).toBeLessThan(seen.indexOf('end'));
    expect(Number(seen[tail]!.split(':')[1])).toBeGreaterThan(env.cfg.spectateDelayMs / env.cfg.snapEveryMs - 5);
    // 終わった直後：まだ遅らせて見ている
    expect(s.v.isOver()).toBe(true);
    expect(s.v.lagging).toBe(true);
    const end = s.v.endedAt!;
    let lastSum = -1;
    let frames = 0;
    let doneAt: number | null = null;
    for (let i = 0; i < 400; i++) {
      env.sim.runUntil(env.sim.now + 50);
      s.frame(a.base + env.sim.now); // 画面は結果へ移らずに frame を呼び続ける
      const t = s.clock.timeF;
      if (!s.v.lagging) {
        doneAt = t;
        break;
      }
      const sum = s.v.view(t).filter((p) => p.id !== s.me).reduce((n, p) => n + p.D, 0);
      expect(sum).toBeGreaterThanOrEqual(lastSum - 1e-9);
      lastSum = sum;
      frames += 1;
    }
    expect(frames).toBeGreaterThan(100); // 約10秒ぶん見られた
    expect(doneAt).not.toBeNull();
    expect(doneAt! - end).toBeGreaterThan(env.cfg.spectateDelayMs - 1000);
    expect(doneAt! - end).toBeLessThan(env.cfg.spectateDelayMs + env.cfg.renderDelayMs + 1500);
    // 追いついたら最後の様子（順位はサーバーと同じ）
    const fin = s.v.view(s.clock.timeF);
    for (const st of mt.v.standings()) expect(fin[st.id]!.rank).toBe(st.rank);
  }, 30_000);

  it('脱落してすぐ（遅れより短い間に）対戦が終わった人にも、終わりの少し前からの様子が届く', async () => {
    // a はずっと正解、b が先に脱落、CPU なし → a が残り1人で勝つ。b は脱落してから数秒で終わる
    const env = new TestEnv('1234', 4242, {});
    const a = env.client(50_000, 30);
    const b = env.client(90_000, 40);
    const seenB = order(b);
    await a.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    b.c.joinRoom(env.room.code, null);
    env.sim.runUntil(env.sim.now + 1500);
    a.c.start();
    autoPlay(env, a, () => false);
    autoPlay(env, b, (g) => g >= 2);
    for (let i = 0; i < 300 && !env.room.match?.isOver(); i++) env.sim.runUntil(env.sim.now + 200);
    env.sim.runUntil(env.sim.now + 200);
    const sb = b.c.session!;
    expect(sb.v.isOver()).toBe(true);
    const tail = seenB.find((x) => x.startsWith('lagTail'));
    expect(tail).toBeDefined();
    expect(sb.v.lagging).toBe(true);
  }, 30_000);
});

describe('CPU・ゴーストの席も本当の位置（O-07b：core の Versus.seatX）', () => {
  it("laneStyle 'real'：観戦者に届く CPU の横位置 = その時刻の本当の位置。判定レーンからの近似とは違う動き（迷い・移動の時刻）が出る", async () => {
    const { env, wa } = await privateMatch({ laneCapRunners: false }, () => false);
    const mt = env.room.match!;
    for (let i = 0; i < 80 && !mt.isOver(); i++) env.sim.runUntil(env.sim.now + 500);
    let n = 0;
    let differ = 0;
    for (const { m } of wa.lag) {
      for (const seat of [2, 3, 4]) {
        expect(m.x[seat]).toBeCloseTo(mt.v.seatX(seat, m.t), 3);
        if (Math.abs(m.x[seat]! - mt.judgedX(seat, m.t)) > 0.01) differ += 1;
        n += 1;
      }
    }
    expect(n).toBeGreaterThan(100);
    expect(differ).toBeGreaterThan(0);
  }, 30_000);
});

describe('まだ走っている人が通っていないゲートの答えは漏らさない（3秒停止で10秒以上ずれても）', () => {
  it('観戦者：相手が「走っている人の判定済みゲート数 L」を過ぎていたら、横位置はゲート L−1 のレーンで止まる', async () => {
    // b はゲート 4・5 で外して約6秒遅れる。遅らせる時間を2秒にして、遅らせるだけでは追い越してしまう場面を作る
    const { env, a, wa } = await privateMatch({ spectateDelayMs: 2000 }, (g) => g === 4 || g === 5);
    const mt = env.room.match!;
    const s = a.c.session!;
    let frozen = 0;
    const bSeat = 1 - s.me;
    const bGatesAt: { at: number; gates: number }[] = [];
    for (let i = 0; i < 400 && !mt.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 100);
      const bv = mt.v.view(mt.v.now)[bSeat]!;
      bGatesAt.push({ at: env.sim.now, gates: bv.state === 'run' || bv.state === 'stop' ? bv.gates : Infinity });
    }
    for (const { m, at } of wa.lag) {
      // その lag を送ったときの b の判定済みゲート数（送ってから届くまで 30ms）
      const L = [...bGatesAt].reverse().find((x) => x.at <= at - 30)?.gates ?? Infinity;
      if (!Number.isFinite(L) || L <= 0) continue;
      for (const seat of [2, 3, 4]) {
        const j = mt.judgedOf(seat);
        const D = m.views[seat]!.D;
        if (j.length >= L && D > L - 1 + 0.2 && m.t > j[L - 1]!.t + 400) {
          expect(m.x[seat]).toBe(j[L - 1]!.lane);
          frozen += 1;
        }
      }
    }
    expect(frozen).toBeGreaterThan(5);
  }, 30_000);

  it("走っている人（laneShowRunning 'delayed'）：自分の判定済みゲート数より先の相手の横位置は止まる。'passed' なら判定レーンの知らせだけ", async () => {
    const { env, b, wb } = await privateMatch({ laneShowRunning: 'delayed', spectateDelayMs: 2000 }, (g) => g === 4 || g === 5);
    const mt = env.room.match!;
    const sb = b.c.session!;
    const mine: { at: number; gates: number }[] = [];
    for (let i = 0; i < 300 && !mt.isOver() && !sb.game.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 100);
      mine.push({ at: env.sim.now, gates: mt.v.view(mt.v.now)[sb.me]!.gates });
    }
    let frozen = 0;
    for (const { m, at } of wb.lag) {
      const L = [...mine].reverse().find((x) => x.at <= at - 40)?.gates;
      if (L === undefined || L <= 0) continue;
      for (const seat of [2, 3, 4]) {
        const j = mt.judgedOf(seat);
        if (j.length >= L && m.views[seat]!.D > L - 1 + 0.2 && m.t > j[L - 1]!.t + 400) {
          expect(m.x[seat]).toBe(j[L - 1]!.lane);
          frozen += 1;
        }
      }
    }
    expect(wb.lag.length).toBeGreaterThan(20);
    expect(frozen).toBeGreaterThan(0);
    expect(sb.v.lagging).toBe(true);
  }, 30_000);
});

describe('開発者画面の値（試遊で比べる）', () => {
  it('ALLOW_DEV_PREFS のときだけ、その人の見え方を変えられる', async () => {
    const on = await privateMatch({}, () => false, { laneShowOut: 'live' }, true);
    for (let i = 0; i < 40; i++) on.env.sim.runUntil(on.env.sim.now + 500);
    // a は 'live'：脱落したあとも、相手が判定済みのゲートのレーンがすぐ届く（自分が通ったゲートより先も）
    expect(on.wa.maxGate).toBeGreaterThanOrEqual(on.a.c.session!.game.stats.length);
    expect(on.wa.lag.length).toBe(0);
    const off = await privateMatch({}, () => false, { laneShowOut: 'live' }, false);
    for (let i = 0; i < 40; i++) off.env.sim.runUntil(off.env.sim.now + 500);
    // 使わない → 既定の 'delayed'
    expect(off.wa.maxGate).toBeLessThan(off.a.c.session!.game.stats.length);
    expect(off.wa.lag.length).toBeGreaterThan(0);
  }, 30_000);

  it('ランクマッチの待ち時間は、その部屋の最初の人の値', async () => {
    const env = new TestEnv('0000', 5, {}, { ranked: true, allowDev: true });
    const a = env.client(50_000, 30, { rankedWaitMs: 5000 });
    a.c.joinRanked(null);
    await env.advance(1000);
    expect(a.c.fillLeft()!).toBeLessThanOrEqual(5000);
    await env.advance(5000);
    expect(a.c.session).not.toBeNull();
  });
});

describe('ランクマッチの待ち時間（O-15）', () => {
  it('既定 120秒（R-23）。残りが30秒未満のときに人が来たら締め切りに10秒足す', async () => {
    const env = new TestEnv('0000', 5, {}, { ranked: true });
    expect(env.cfg.rankedWaitMs).toBe(120_000);
    expect(env.cfg.rankedExtendMs).toBe(10_000);
    expect(env.cfg.rankedExtendBelowMs).toBe(30_000);
    expect(env.cfg.rankedMaxWaitMs).toBe(180_000);
    const cs = Array.from({ length: 7 }, (_, i) => env.client(10_000 * (i + 1), 30));
    const room = () => env.lobby!.list()[0]!;
    const now = () => 1_000_000 + env.sim.now;
    cs[0]!.c.joinRanked(null);
    await env.advance(400);
    const at0 = room().fillAt()!;
    expect(at0 - (now() - 400)).toBeGreaterThanOrEqual(120_000 - 100);
    const t0 = at0 - 120_000; // 最初の人が並んだ時刻（サーバーの時計）
    // 60秒後に来た人：残り60秒（30秒以上）なので延ばさない
    await env.advance(60_000);
    cs[1]!.c.joinRanked(null);
    await env.advance(400);
    expect(room().fillAt()).toBe(at0);
    // 残り31秒で来た人：まだ30秒以上なので延ばさない
    await env.advance(at0 - now() - 31_000);
    cs[2]!.c.joinRanked(null);
    await env.advance(400);
    expect(room().fillAt()).toBe(at0);
    // 残り25秒で来た人：締め切りに10秒足す（残り10秒に戻すのではない）
    await env.advance(at0 - now() - 25_000);
    cs[3]!.c.joinRanked(null);
    await env.advance(400);
    const at1 = room().fillAt()!;
    expect(at1).toBe(at0 + 10_000);
    // 足したあと残り35秒前後：30秒以上なので次の人では延ばさない
    expect(at1 - now()).toBeGreaterThanOrEqual(30_000);
    cs[4]!.c.joinRanked(null);
    await env.advance(400);
    expect(room().fillAt()).toBe(at1);
    // 残り5秒で来た人：さらに10秒（最初の人から140秒）
    await env.advance(at1 - now() - 5000);
    cs[5]!.c.joinRanked(null);
    await env.advance(400);
    const at2 = room().fillAt()!;
    expect(at2).toBe(at1 + 10_000);
    // 残り5秒で来た人：さらに10秒（最初の人から150秒）
    await env.advance(at2 - now() - 5000);
    cs[6]!.c.joinRanked(null);
    await env.advance(400);
    expect(room().fillAt()).toBe(t0 + 150_000);
    expect(room().state).toBe('lobby');
    await env.advance(t0 + 150_000 - now() + 1000);
    expect(room().state).toBe('playing');
    expect(cs[0]!.c.session).not.toBeNull();
  }, 120_000);

  it('上限 180秒：残り30秒未満で人が来つづけると、6回目の延長（7人目）でちょうど180秒。抜けた人のかわりに来た人では延びない', async () => {
    const env = new TestEnv('0000', 6, {}, { ranked: true });
    const cs = Array.from({ length: 8 }, (_, i) => env.client(10_000 * (i + 1), 30));
    const room = () => env.lobby!.list()[0]!;
    const now = () => 1_000_000 + env.sim.now;
    cs[0]!.c.joinRanked(null);
    await env.advance(400);
    const t0 = room().fillAt()! - 120_000;
    const ats: number[] = [];
    for (let i = 1; i < 7; i++) {
      await env.advance(room().fillAt()! - now() - 3000);
      cs[i]!.c.joinRanked(null);
      await env.advance(400);
      ats.push(room().fillAt()! - t0);
    }
    expect(ats.map((x) => Math.round(x / 1000))).toEqual([130, 140, 150, 160, 170, 180]);
    expect(room().state).toBe('lobby'); // 7人：まだそろっていない
    // 1人抜けて、別の人が来る（7回目の延長にあたる）：上限で延びない
    cs[1]!.c.leave();
    await env.advance(room().fillAt()! - now() - 3000);
    cs[7]!.c.joinRanked(null);
    await env.advance(400);
    expect(room().fillAt()).toBe(t0 + 180_000);
    expect(room().state).toBe('lobby');
    await env.advance(t0 + 180_000 - now() + 1000);
    expect(room().state).toBe('playing');
  }, 120_000);

  it('開発者画面の値（ALLOW_DEV_PREFS）で、しきい値・足す量を変えられる（その部屋の最初の人の値）', async () => {
    const env = new TestEnv('0000', 7, {}, { ranked: true, allowDev: true });
    const a = env.client(10_000, 30, { rankedWaitMs: 60_000, rankedExtendBelowMs: 50_000, rankedExtendMs: 20_000 });
    const b = env.client(20_000, 30);
    const room = () => env.lobby!.list()[0]!;
    const now = () => 1_000_000 + env.sim.now;
    a.c.joinRanked(null);
    await env.advance(400);
    const at0 = room().fillAt()!;
    // 残り45秒（既定の30秒なら延ばさないが、しきい値50秒なので延ばす）
    await env.advance(at0 - now() - 45_000);
    b.c.joinRanked(null);
    await env.advance(400);
    expect(room().fillAt()).toBe(at0 + 20_000);
  });
});
