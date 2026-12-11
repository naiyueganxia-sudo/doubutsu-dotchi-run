import { describe, expect, it } from 'vitest';
import type { ServerMsg } from '../src/online/protocol.ts';
import { autoPlay, TestEnv, type TestClient } from './online-harness.ts';

/**
 * シードを渡さず、見える少し前のゲートだけを配る（Q-46 ⑤・docs/online-design.md 19章。ユーザー決定 2026-12-11 R-49）。
 * コアの GateFeed・Versus.feedUntil の上で、サーバーが席ごとに配り、ブラウザは届いた分だけで走る。
 */

/** そのブラウザに届いたメッセージを、届いた時刻つきで横取りして記録する */
function tap(env: TestEnv, tc: TestClient): { t: number; m: ServerMsg }[] {
  const out: { t: number; m: ServerMsg }[] = [];
  const hook = () => {
    const ws = tc.sockets[tc.sockets.length - 1];
    if (!ws || (ws as unknown as { tapped?: boolean }).tapped) return;
    (ws as unknown as { tapped?: boolean }).tapped = true;
    const orig = ws.onmessage;
    ws.onmessage = (ev) => {
      out.push({ t: env.sim.now, m: JSON.parse(String(ev.data)) as ServerMsg });
      (orig ?? (() => {}))(ev);
    };
  };
  const step = () => {
    hook();
    env.sim.at(env.sim.now + 5, step);
  };
  step();
  return out;
}

/** プライベートルームで、人 n 人＋弱い CPU 1人。全員 autoPlay（missAt でミス） */
async function room(n: number, latency: number | ((i: number) => number), missAt: (i: number, g: number) => boolean) {
  const env = new TestEnv('5151', 42);
  const cs: TestClient[] = [];
  for (let i = 0; i < n; i++) cs.push(env.client(10_000 * (i + 1), typeof latency === 'number' ? latency : latency(i)));
  await cs[0]!.c.createRoom(null);
  env.sim.runUntil(env.sim.now + 300);
  for (let i = 1; i < n; i++) cs[i]!.c.joinRoom('5151', null);
  env.sim.runUntil(env.sim.now + 500);
  cs[0]!.c.addBot('weak');
  env.sim.runUntil(env.sim.now + 300);
  const taps = cs.map((tc) => tap(env, tc));
  cs.forEach((tc, i) => autoPlay(env, tc, (g) => missAt(i, g)));
  return { env, cs, taps };
}

const maxGate = (ms: { m: ServerMsg }[]) => {
  let x = -1;
  for (const { m } of ms) {
    const gs = m.type === 'start' ? m.gates : m.type === 'gates' ? m.add : m.type === 'sync' ? m.gates : [];
    for (const g of gs) x = Math.max(x, g.index);
  }
  return x;
};

describe('ゲートを少しずつ配る（19章）', () => {
  it("シードは対戦中は届かない。'start' に最初のゲート（gate(0) が読める）。終わったら 'course' でシード", async () => {
    const { env, cs, taps } = await room(2, 30, (i, g) => g >= [12, 25][i]!);
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 500);
    const s = cs[1]!.c.session!;
    expect(s.match.id.length).toBeGreaterThan(0);
    expect(JSON.stringify(s.match)).not.toContain('seed');
    expect(s.game.hasGate(0)).toBe(true);
    expect(s.courseSeed).toBeNull();
    for (let k = 0; k < 300 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    env.sim.runUntil(env.sim.now + 500);
    expect(env.room.match!.verified).toBe(true);
    expect(s.courseSeed).toBe(env.room.match!.seed);
    // 'course' より前のメッセージにシードは入らない
    const before = taps[1]!.filter(({ m }) => m.type !== 'course');
    expect(before.some(({ m }) => JSON.stringify(m).includes(`"seed":`))).toBe(false);
  }, 60_000);

  it('走っている人に届くゲートは、その人が今いるところから「見え始め＋gateLead（＋確定待ちの1）」先まで（それより先は届かない）', async () => {
    const { env, cs, taps } = await room(2, 40, (i, g) => g >= [20, 60][i]!);
    const lead = env.cfg.gateLead;
    const checks: { got: number; bound: number }[] = [];
    // 届くたびに、その時点で配ってよい範囲と比べる
    for (const [i, tc] of cs.entries()) {
      const seen = taps[i]!;
      let n = 0;
      const watch = () => {
        const mt = env.room.match;
        if (mt && !mt.isOver() && seen.length > n) {
          n = seen.length;
          const seat = tc.c.session?.me ?? -1;
          const v = seat >= 0 ? mt.v.view(mt.v.now)[seat]! : null;
          // サーバーが判定したゲート数（＝今いるところ）＋ 見え始め ＋ lead ＋ 1（判定は確定時刻まで＝約0.25秒遅れ）＋ 1（次のゲートへ向かっている途中）
          const ahead = tc.c.session?.game.cfg.view.gatesAhead;
          if (v && ahead !== undefined && (v.state === 'run' || v.state === 'stop')) checks.push({ got: maxGate(seen), bound: v.gates + ahead + lead + 2 });
        }
        env.sim.at(env.sim.now + 1, watch);
      };
      watch();
    }
    cs[0]!.c.start();
    for (let k = 0; k < 300 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    expect(checks.length).toBeGreaterThan(20);
    for (const c of checks) expect(c.got).toBeLessThanOrEqual(c.bound);
    // ちゃんと先まで届いている（見え始めの分は届いている）
    expect(Math.max(...checks.map((c) => c.got))).toBeGreaterThan(20);
  }, 60_000);

  it('ふつうの回線の遅れ（片道30〜250ms）なら、届くのを待つことはない。結果はサーバーと同じ', async () => {
    const { env, cs } = await room(3, (i) => [30, 120, 250][i]!, (i, g) => g >= [15, 30, 45][i]!);
    let waited = 0;
    const watch = () => {
      for (const tc of cs) if (tc.c.session?.waiting) waited++;
      env.sim.at(env.sim.now + 16, watch);
    };
    watch();
    cs[0]!.c.start();
    for (let k = 0; k < 300 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    expect(waited).toBe(0);
    expect(env.room.match!.verified).toBe(true);
    for (const tc of cs) {
      const s = tc.c.session!;
      expect(s.game.summary().score).toBe(env.room.match!.v.ownGame(s.me).summary().score);
    }
  }, 60_000);

  it("配ったゲートが遅れて届き、届くのを待っても（'gates' を20秒止める。先に配った5ゲートぶん＝約12秒を越える）、結果はサーバーと同じ", async () => {
    const env = new TestEnv('5252', 7);
    const a = env.client(10_000, 40);
    await a.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    a.c.addBot('weak');
    env.sim.runUntil(env.sim.now + 300);
    // 対戦の15〜35秒のあいだに届く 'gates' を止めて、35秒にまとめて届ける（ほかのメッセージは止めない）
    const ws = a.sockets[a.sockets.length - 1]!;
    const orig = ws.onmessage!;
    const held: unknown[] = [];
    let startAt = Infinity;
    ws.onmessage = (ev) => {
      const t = env.sim.now - startAt;
      if (String(ev.data).startsWith('{"type":"gates"') && t >= 15_000 && t < 35_000) {
        held.push(ev);
        if (held.length === 1) env.sim.at(startAt + 35_000, () => held.splice(0).forEach((e) => orig(e as MessageEvent)));
        return;
      }
      orig(ev);
    };
    autoPlay(env, a, (g) => g >= 25);
    let waited = 0;
    const watch = () => {
      if (a.c.session?.waiting) waited++;
      env.sim.at(env.sim.now + 16, watch);
    };
    watch();
    a.c.start();
    startAt = env.sim.now;
    for (let k = 0; k < 300 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    env.sim.runUntil(env.sim.now + 1000);
    expect(waited).toBeGreaterThan(0);
    expect(env.room.match!.verified).toBe(true);
    expect(a.c.session!.game.summary()).toEqual(env.room.match!.v.ownGame(a.c.session!.me).summary());
  }, 60_000);

  it('つなぎ直すと、配ったゲートが全部 sync で戻る（同じ対戦のまま続く）', async () => {
    const { env, cs } = await room(2, 40, (i, g) => g >= [40, 80][i]!);
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 20_000);
    const s = cs[1]!.c.session!;
    const had = s.gatesReceived;
    expect(had).toBeGreaterThan(3);
    env.dropSocket(cs[1]!);
    env.sim.runUntil(env.sim.now + 4000);
    expect(cs[1]!.c.session).toBe(s); // 同じ対戦（match.id で見分ける）
    expect(s.gatesReceived).toBeGreaterThanOrEqual(had);
    for (let k = 0; k < 300 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    expect(env.room.match!.verified).toBe(true);
  }, 60_000);
});
