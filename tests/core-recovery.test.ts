import { describe, expect, it } from 'vitest';
import { defaultConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import { Game, type GameEvent } from '../src/core/game.ts';
import { createGame, decodeLog, encodeLog, replay, type CourseFactory } from '../src/core/replay.ts';
import { Rng } from '../src/core/rng.ts';
import { FixedCourse, RandomCourse } from '../src/core/stubCourse.ts';
import { Tempo } from '../src/core/tempo.ts';

/**
 * ミス後の停止（cfg.recovery.pauseMs）。
 * 基本設定：通過間隔 1000ms 一定、停止なしなら T[i] = 1000 + 1000i。停止 3000ms。プレイヤーは動かない（左のまま）
 */
function cfgWith(pauseMs: number, mod?: (c: GameConfig) => void): GameConfig {
  const c = defaultConfig('standard');
  c.tempo = { initialIntervalMs: 1000, minIntervalMs: 500, levelStepGates: 100000 };
  c.leadInGates = 1;
  c.recovery = { pauseMs };
  mod?.(c);
  return c;
}

function mk(answers: Lane[], pauseMs = 3000, mod?: (c: GameConfig) => void): Game {
  const c = cfgWith(pauseMs, mod);
  return new Game(c, new FixedCourse(answers), new Tempo(c));
}

const types = (ev: GameEvent[]) => ev.map((e) => e.type);

describe('ミス後の停止', () => {
  it('既定値は 3000ms（有効）', () => {
    expect(defaultConfig().recovery.pauseMs).toBe(3000);
  });

  it('ミスしたゲートの時刻から止まり、以降のゲート時刻が後ろにずれる', () => {
    const g = mk([1, 0, 0]); // ゲート0は右が正解 → 左のままなのでミス
    expect(g.gateTime(1)).toBe(2000); // まだミスしていない（予定時刻）
    g.advanceTo(1000);
    const ev = g.drainEvents();
    expect(types(ev)).toEqual(['gate', 'stopStart']);
    expect(ev[1]).toEqual({ type: 'stopStart', index: 0, t: 1000, until: 4000, ms: 3000 });
    expect(g.gateTime(0)).toBe(1000);
    expect(g.gateTime(1)).toBe(5000);
    expect(g.gateTime(2)).toBe(6000);
    expect(g.stops).toEqual([{ index: 0, start: 1000, end: 4000 }]);
  });

  it('止まっている間は前進位置が変わらず、再開後は通常の速さで進む', () => {
    const g = mk([1, 0, 0]);
    g.advanceTo(1000);
    expect(g.positionAt(1000)).toBe(0);
    expect(g.positionAt(2500)).toBe(0);
    expect(g.positionAt(4000)).toBe(0);
    expect(g.positionAt(4500)).toBeCloseTo(0.5, 10);
    expect(g.positionAt(5000)).toBe(1);
    expect(g.positionAt(5500)).toBeCloseTo(1.5, 10);
    // 停止前は今まで通り
    expect(g.positionAt(500)).toBeCloseTo(-0.5, 10);
  });

  it('stopAt：停止中（start ≤ t < end）だけ停止を返す', () => {
    const g = mk([1, 0, 0]);
    expect(g.stopAt(500)).toBeNull();
    g.advanceTo(1000);
    expect(g.stopAt()).toEqual({ index: 0, start: 1000, end: 4000 });
    expect(g.stopAt(3999)).not.toBeNull();
    expect(g.stopAt(4000)).toBeNull();
  });

  it('再開イベントは再開時刻に出る（次のゲートより前）', () => {
    const g = mk([1, 0, 0]);
    g.advanceTo(3999);
    expect(types(g.drainEvents())).toEqual(['gate', 'stopStart']);
    g.advanceTo(4000);
    expect(g.drainEvents()).toEqual([{ type: 'stopEnd', index: 0, t: 4000 }]);
    // まとめて進めても順序は 再開 → 次のゲート
    const h = mk([1, 0, 0]);
    h.advanceTo(5000);
    expect(types(h.drainEvents())).toEqual(['gate', 'stopStart', 'stopEnd', 'gate']);
  });

  it('バリアが0になるミスでは止まらない', () => {
    const g = mk([1, 1], 3000, (c) => (c.barrier = { initial: 1, max: 1 }));
    g.advanceTo(10000);
    expect(types(g.drainEvents())).toEqual(['gate', 'over']);
    expect(g.stops).toEqual([]);
    expect(g.summary()).toMatchObject({ status: 'over', timeMs: 1000, stops: 0, stoppedMs: 0 });
  });

  it('止まっている間もレーン入力を受け付け、次のゲートの判定に反映される（B方式）', () => {
    const g = mk([1, 1, 0]);
    g.advanceTo(1000); // ゲート0 ミス、4000 まで停止
    expect(g.input(1, 2500)).toBe(true);
    expect(g.mover.xAt(2700)).toBe(1); // 前進が止まっていても移動は進む
    g.advanceTo(5000);
    const gate1 = g.drainEvents().find((e) => e.type === 'gate' && e.index === 1);
    expect(gate1).toMatchObject({ correct: true, lane: 1 });
    expect(g.inputs).toEqual([{ t: 2500, lane: 1 }]);
  });

  it('ミスのたびに積み重なり、統計と結果に記録される', () => {
    const g = mk([1, 1, 0, 0], 3000, (c) => (c.barrier = { initial: 3, max: 3 }));
    g.advanceTo(100000);
    // ゲート0 ミス(1000, 停止〜4000) → ゲート1 ミス(5000, 停止〜8000) → ゲート2 正解(9000) → ゲート3 正解(10000) → … バリア1で残り正解が続く
    expect(g.gateTime(1)).toBe(5000);
    expect(g.gateTime(2)).toBe(9000);
    expect(g.gateTime(3)).toBe(10000);
    expect(g.stats.slice(0, 4).map((s) => [s.gateT, s.stopMs])).toEqual([
      [1000, 3000],
      [5000, 3000],
      [9000, 0],
      [10000, 0],
    ]);
    const s = g.summary();
    expect(s.stops).toBe(2);
    expect(s.stoppedMs).toBe(6000);
  });

  it('速度・レベル・得点は止まっても変わらない（ゲート番号で決まる）', () => {
    const run = (pauseMs: number) => {
      const c = defaultConfig('short');
      c.recovery = { pauseMs };
      c.barrier = { initial: 9, max: 9 };
      const tempo = new Tempo(c);
      const g = new Game(c, new RandomCourse(5, (i) => tempo.stateForGate(i)), tempo);
      // 偶数ゲートは正解、奇数ゲートはわざと外す（各ゲートの直前のゲート通過時刻に入力）
      for (let i = 0; i < 12; i++) {
        const want = i % 2 === 0 ? g.gate(i).answerLane : ((1 - g.gate(i).answerLane) as Lane);
        g.input(want, i === 0 ? 0 : g.gateTime(i - 1));
        g.advanceTo(g.gateTime(i));
      }
      return g;
    };
    const a = run(0);
    const b = run(3000);
    const pick = (g: Game) => g.stats.map((s) => [s.index, s.correct, s.points, s.level, s.intervalMs]);
    expect(pick(b)).toEqual(pick(a));
    expect(b.score).toBe(a.score);
    expect(b.summary().stops).toBe(6);
    // ゲート11 より前の停止はゲート 1,3,5,7,9 の5回
    expect(b.gateTime(11) - a.gateTime(11)).toBe(5 * 3000);
  });

  it('pauseMs = 0、または設定に recovery がなければ止まらない（ルール版1と同じ動き）', () => {
    const g = mk([1, 0], 0);
    g.advanceTo(1000);
    expect(types(g.drainEvents())).toEqual(['gate']);
    expect(g.gateTime(1)).toBe(2000);
    const c = cfgWith(3000);
    delete (c as Partial<GameConfig>).recovery;
    const h = new Game(c, new FixedCourse([1, 0]), new Tempo(c));
    expect(h.stopMs).toBe(0);
    h.advanceTo(2000);
    expect(h.stops).toEqual([]);
  });

  it('不正な値（負・NaN）は 0、小数は切り捨て', () => {
    expect(mk([0], -5).stopMs).toBe(0);
    expect(mk([0], Number.NaN).stopMs).toBe(0);
    expect(mk([0], 1500.7).stopMs).toBe(1500);
  });
});

describe('ミス後の停止：決定性と再生', () => {
  const makeCourse: CourseFactory = (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));

  function cfg(): GameConfig {
    const c = defaultConfig('short');
    c.barrier = { initial: 5, max: 5 };
    return c;
  }

  /** フレーム刻みで進め、停止中にも入力する */
  function play(seed: number, frameOf: (r: Rng) => number) {
    const g = createGame({ seed, cfg: cfg(), makeCourse });
    const r = new Rng(seed * 7 + 1);
    const ri = new Rng(seed * 13 + 5); // 入力は刻みと独立に決める
    const inputs: { t: number; lane: Lane }[] = [];
    for (let t = 0; t < 400000; ) {
      t += 30 + ri.int(400);
      inputs.push({ t, lane: ri.chance(0.5) ? 1 : 0 });
    }
    let k = 0;
    let f = 0;
    const events: GameEvent[] = [];
    while (g.status === 'playing' && f < 400000) {
      f += frameOf(r);
      while (k < inputs.length && inputs[k].t <= f) {
        g.input(inputs[k].lane, inputs[k].t);
        k++;
      }
      g.advanceTo(f);
      events.push(...g.drainEvents());
    }
    return { g, events };
  }

  it('フレーム刻みを変えても同じ結果（停止を含む）', () => {
    for (const seed of [1, 2, 3]) {
      const a = play(seed, () => 16);
      const b = play(seed, (r) => 1 + r.int(120));
      expect(a.g.status).toBe('over');
      expect(a.g.stops.length).toBeGreaterThan(0);
      expect(b.g.stats).toEqual(a.g.stats);
      expect(b.g.stops).toEqual(a.g.stops);
      expect(b.g.inputs).toEqual(a.g.inputs);
      expect(b.events).toEqual(a.events);
      expect(b.g.summary()).toEqual(a.g.summary());
    }
  });

  it('記録から再生すると同じ結果（停止中の入力を含む）', () => {
    for (const seed of [4, 5, 6]) {
      const { g } = play(seed, () => 16);
      const inStop = g.inputs.filter((p) => g.stops.some((s) => s.start <= p.t && p.t < s.end));
      expect(inStop.length).toBeGreaterThan(0);
      const log = decodeLog(encodeLog(g.inputs)!)!;
      const res = replay({ seed, cfg: cfg(), makeCourse }, log);
      expect(res.ended).toBe('over');
      expect(res.acceptedInputs).toBe(log.length);
      expect(res.game.stats).toEqual(g.stats);
      expect(res.game.stops).toEqual(g.stops);
      const { game, ...rest } = res;
      expect(rest).toMatchObject(g.summary());
    }
  });
});
