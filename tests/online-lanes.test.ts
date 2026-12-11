import { describe, expect, it } from 'vitest';
import type { OnlineConfig } from '../src/online/config.ts';
import type { LaneMark, ServerMsg } from '../src/online/protocol.ts';
import { autoPlay, TestEnv, type TestClient } from './online-harness.ts';

/**
 * 相手のレーンの見せ方（O-07）：観戦で相手が道の真ん中を歩いていた（ユーザーの試遊、2026-12-01）への対応。
 * サーバーは「判定済みのゲートで通ったレーン」を見る人ごとに見せてよいぶんだけ送り、ブラウザはそこから横位置を作る。
 */

function lanesOf(tc: TestClient): LaneMark[] {
  const out: LaneMark[] = [];
  const c = tc.c as unknown as { handle: (m: ServerMsg) => void };
  const orig = c.handle.bind(tc.c);
  c.handle = (m: ServerMsg) => {
    if (m.type === 'lanes') out.push(...m.add);
    orig(m);
  };
  return out;
}

/** プライベートルーム：人2＋bot2。a は早く脱落、b は長く走る */
async function privateMatch(cfg: Partial<OnlineConfig> = {}) {
  const env = new TestEnv('1234', 4242, { laneShowOut: 'live', ...cfg });
  const a = env.client(50_000, 30);
  const b = env.client(90_000, 40);
  const la = lanesOf(a);
  const lb = lanesOf(b);
  await a.c.createRoom(null);
  env.sim.runUntil(env.sim.now + 300);
  b.c.joinRoom(env.room.code, null);
  env.sim.runUntil(env.sim.now + 1500);
  a.c.addBot('strong');
  a.c.addBot('strong');
  env.sim.runUntil(env.sim.now + 300);
  a.c.start();
  autoPlay(env, a, (g) => g >= 3);
  autoPlay(env, b, (g) => g >= 60);
  env.sim.runUntil(env.sim.now + 4000);
  return { env, a, b, la, lb };
}

describe('判定レーンの記録（サーバー）', () => {
  it('人の席は本人の判定イベントのレーンと同じ。CPU の席は正誤と正解レーンから求めたもので、正解数が合う', async () => {
    const { env, a } = await privateMatch();
    const s = a.c.session!;
    for (let i = 0; i < 300 && !s.v.isOver(); i++) env.sim.runUntil(env.sim.now + 2000);
    const mt = env.room.match!;
    expect(mt.isOver()).toBe(true);
    // 人の席：受け付けた入力から作った自分の Game の判定と同じ
    for (const seat of [0, 1]) {
      const g = mt.v.ownGame(seat);
      const j = mt.judgedOf(seat);
      expect(j.length).toBe(g.stats.length);
      g.stats.forEach((st, i) => expect(j[i]!.lane === g.gate(i).answerLane).toBe(st.correct));
    }
    // CPU の席：求めたレーンで正解した数 = その席の正解数
    for (const { player, summary } of mt.v.summaries().slice(2)) {
      const j = mt.judgedOf(player);
      expect(j.length).toBe(summary.gates);
      expect(j.filter((x, i) => x.lane === s.game.gate(i).answerLane).length).toBe(summary.correct);
    }
  });
});

describe("見る人ごとに送るぶん（観戦は 'live'：判定レーンをすぐ）", () => {
  it('走っている人には、自分がもう通ったゲートのぶんだけ。脱落した人には判定済みのぶんをすぐ全部', async () => {
    const { env, a, la, lb } = await privateMatch();
    const mt = env.room.match!;
    const sa = a.c.session!;
    let checkedRunning = 0;
    let checkedOut = 0;
    for (let i = 0; i < 400 && !mt.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 250);
      const views = mt.v.view(mt.v.now);
      // b（走っている）：どの相手も、b の判定済みゲート数より先のレーンは届いていない
      if (views[1]!.state === 'run' || views[1]!.state === 'stop') {
        for (const [seat, g] of lb) {
          expect(seat).not.toBe(1);
          expect(g).toBeLessThan(views[1]!.gates);
        }
        checkedRunning += 1;
      }
      // a（脱落）：相手の判定済みのぶんは、ほぼすぐ（数 tick 以内）届く
      if (views[0]!.state === 'out' && i % 8 === 0) {
        for (const seat of [1, 2, 3]) expect(sa.v.lanesKnown(seat)).toBeGreaterThanOrEqual(mt.judgedOf(seat).length - 1);
        checkedOut += 1;
      }
    }
    expect(checkedRunning).toBeGreaterThan(10);
    expect(checkedOut).toBeGreaterThan(3);
    // b にも何か届いている（先にいる相手の、b が通ったゲートぶん）
    expect(lb.length).toBeGreaterThan(5);
    expect(la.some(([seat]) => seat === 0)).toBe(false); // 自分のぶんは送らない
  });

  it("laneShowOut 'none'・laneShowRunning 'none'：対戦中は送らない（終わったら全部）", async () => {
    const { env, la, lb } = await privateMatch({ laneShowOut: 'none', laneShowRunning: 'none' });
    const mt = env.room.match!;
    for (let i = 0; i < 300 && !mt.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 1000);
      if (!mt.isOver()) {
        expect(la).toEqual([]);
        expect(lb).toEqual([]);
      }
    }
    env.sim.runUntil(env.sim.now + 500);
    expect(la.length).toBe([1, 2, 3].reduce((n, s) => n + mt.judgedOf(s).length, 0));
  });
});

describe('観戦の見た目（ブラウザ）', () => {
  it('ランクマッチで脱落して観戦：相手（ゴースト・CPU）は真ん中を歩かず、レーンを行き来する。前進位置は後ろへ戻らない', async () => {
    const env = new TestEnv('0000', 99, { laneShowOut: 'live' }, { ranked: true });
    const a = env.client(50_000, 40);
    a.c.joinRanked(null);
    autoPlay(env, a, (g) => g >= 2);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    const s = a.c.session!;
    while (!s.game.isOver()) env.sim.runUntil(env.sim.now + 500);
    const xs: number[] = [];
    const lastD = new Map<number, number>();
    for (let i = 0; i < 1500 && !s.v.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 40);
      const t = s.clock.timeF;
      const view = s.v.view(t);
      for (let id = 0; id < 8; id++) {
        if (id === s.me) continue;
        const p = view[id]!;
        if (p.state !== 'run' && p.state !== 'stop') continue;
        const x = s.v.laneX(s.me, id, t)!;
        expect(x).not.toBeNull();
        xs.push(x);
        // 遅れを足していく間も、前進位置は戻らない
        const before = lastD.get(id);
        if (before !== undefined) expect(p.D).toBeGreaterThanOrEqual(before - 1e-9);
        lastD.set(id, p.D);
      }
    }
    expect(xs.length).toBeGreaterThan(1000);
    const mid = xs.filter((x) => x > 0.02 && x < 0.98).length;
    expect(mid / xs.length).toBeLessThan(0.15); // 動いている途中だけ
    expect(xs.some((x) => x === 0)).toBe(true);
    expect(xs.some((x) => x === 1)).toBe(true);
  }, 60_000);

  it('観戦：相手がゲートを通る瞬間（前進位置が整数 k を越える）には、ゲート k で判定されたレーンにいる', async () => {
    const env = new TestEnv('0000', 99, { laneShowOut: 'live' }, { ranked: true });
    const a = env.client(50_000, 40);
    a.c.joinRanked(null);
    autoPlay(env, a, (g) => g >= 2);
    await env.advance(env.cfg.rankedWaitMs + 1000);
    const s = a.c.session!;
    while (!s.game.isOver()) env.sim.runUntil(env.sim.now + 500);
    env.sim.runUntil(env.sim.now + 2000); // 表示の遅れが観戦用に移り終わるまで
    const mt = env.lobby!.list()[0]!.match!;
    const prev = new Map<number, number>();
    let n = 0;
    let ok = 0;
    for (let i = 0; i < 3000 && !s.v.isOver(); i++) {
      env.sim.runUntil(env.sim.now + 16);
      const t = s.clock.timeF;
      const view = s.v.view(t);
      for (let id = 0; id < 8; id++) {
        const p = view[id]!;
        if (id === s.me || (p.state !== 'run' && p.state !== 'stop')) continue;
        const pd = prev.get(id);
        prev.set(id, p.D);
        if (pd === undefined || Math.floor(pd) === Math.floor(p.D)) continue;
        const k = Math.floor(p.D);
        n += 1;
        if (Math.abs(s.v.laneX(s.me, id, t)! - mt.judgedOf(id)[k]!.lane) < 0.05) ok += 1;
      }
    }
    expect(n).toBeGreaterThan(30);
    expect(ok / n).toBeGreaterThan(0.95);
  }, 60_000);

  it('走っている間は、相手の先のゲートのレーンが届かないので、最後に分かっているレーンのまま（真ん中にしない）', async () => {
    const { env, b } = await privateMatch();
    env.sim.runUntil(env.sim.now + 20_000);
    const s = b.c.session!;
    expect(s.game.isOver()).toBe(false);
    const t = s.clock.timeF;
    for (const id of [0, 2, 3]) {
      const x = s.v.laneX(s.me, id, t);
      expect(x === 0 || x === 1 || (x !== null && x > 0 && x < 1)).toBe(true);
      expect(x).not.toBe(0.5);
    }
  });

  it('再接続したら最初から送り直す', async () => {
    const { env, a } = await privateMatch();
    env.sim.runUntil(env.sim.now + 15_000);
    const before = [1, 2, 3].map((seat) => a.c.session!.v.lanesKnown(seat));
    expect(Math.min(...before)).toBeGreaterThan(0);
    const la2 = lanesOf(a);
    env.dropSocket(a);
    env.sim.runUntil(env.sim.now + 3000);
    expect(a.c.status).toBe('open');
    expect(la2.filter(([, g]) => g === 0).length).toBe(3);
  });
});
