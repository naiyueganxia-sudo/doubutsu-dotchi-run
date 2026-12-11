import { describe, expect, it } from 'vitest';
import { officialConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import { Game, type InputRecord } from '../src/core/game.ts';
import { GateFeed, GateNotReadyError, feedUntil } from '../src/core/gateFeed.ts';
import { createGame, replay, type CourseFactory } from '../src/core/replay.ts';
import { FixedCourse } from '../src/core/stubCourse.ts';
import { Tempo } from '../src/core/tempo.ts';
import { Versus } from '../src/core/versus.ts';
import { simCourse } from '../sim/course.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/**
 * Q-46 ⑤（R-49）：届いた分のゲートだけで進む Game（GateFeed）。
 * 同じ入力なら、ゲートの届き方によらず、結果は全部届いていたときと同じ。
 */

const mc: CourseFactory = simCourse('mix');
const LIMIT = 30 * 60_000;

/** 全部届いているコースで人のお手本を走らせ、入力の列と結果を取る */
function fullRun(seed: number, who = 0, cfg: GameConfig = officialConfig()) {
  const g = createGame({ seed, cfg, makeCourse: mc });
  playHumanLike(g, HUMANLIKES[who], seed, LIMIT);
  return g;
}

/** 同じシードのゲームを、GateFeed で動かす（中身は普通のコースから取る） */
function streamed(seed: number, cfg: GameConfig = officialConfig()) {
  const tempo = new Tempo(cfg);
  const src = mc(seed, tempo, cfg);
  const feed = new GateFeed();
  const g = new Game(cfg, feed, tempo);
  return { g, feed, src };
}

const resultOf = (g: Game) => ({ summary: g.summary(), stats: g.stats, stops: g.stops, inputs: g.inputs, over: g.isOver() });

describe('GateFeed', () => {
  it('push・has・get・contiguous、同じ番号の2回目', () => {
    const cfg = officialConfig();
    const src = mc(1, new Tempo(cfg), cfg);
    const f = new GateFeed();
    expect(f.contiguous).toBe(0);
    f.push(src.get(1));
    expect(f.has(1)).toBe(true);
    expect(f.has(0)).toBe(false);
    expect(f.contiguous).toBe(0);
    f.push(src.get(0));
    expect(f.contiguous).toBe(2);
    expect(f.get(1)).toEqual(src.get(1));
    expect(() => f.get(5)).toThrow(GateNotReadyError);
    f.push(JSON.parse(JSON.stringify(src.get(0)))); // 同じ中身は無視
    expect(() => f.push({ ...src.get(0), answerLane: (1 - src.get(0).answerLane) as Lane })).toThrow();
    expect(() => f.push({ ...src.get(0), index: -1 })).toThrow(RangeError);
  });
});

describe('Game を届いた分だけで進める', () => {
  it('サーバーのように少し先まで配りながら進めると、全部届いていたときと同じ結果', () => {
    for (const [seed, who] of [[1, 0], [2, 1], [3, 0], [4, 1], [5, 0]] as const) {
      const full = fullRun(seed, who);
      const { g, feed, src } = streamed(seed);
      // 50ms ごとの刻みで、配る → 入力 → 進める（入力は記録の時刻どおり）
      const ins = [...full.inputs];
      let k = 0;
      for (let t = 0; !g.isOver() && t < LIMIT; t += 50) {
        const until = feedUntil(g, t, 2);
        for (let i = feed.contiguous; i <= until; i++) feed.push(src.get(i));
        while (k < ins.length && ins[k].t <= t) {
          g.input(ins[k].lane, ins[k].t);
          k++;
        }
        g.advanceTo(t);
        expect(g.waitingGate).toBeNull();
      }
      expect(resultOf(g)).toEqual(resultOf(full));
    }
  });

  it('ゲートが遅れて届いても（待っているあいだの入力を含めて）結果は同じ', () => {
    for (const seed of [11, 12, 13, 14]) {
      const full = fullRun(seed, seed % 2);
      const { g, feed, src } = streamed(seed);
      const ins = [...full.inputs];
      let k = 0;
      let waited = 0;
      let queued = 0;
      // 9秒おきに「次のゲートまで」しか届かない（そのあいだに次の次のゲートの時刻が来ると待つ）
      for (let t = 0; !g.isOver() && t < LIMIT; t += 50) {
        if (t % 9000 === 0) for (let i = feed.contiguous, last = Math.max(0, Math.floor(g.positionAt(g.heldTime(t)))) + 1; i <= last; i++) feed.push(src.get(i));
        while (k < ins.length && ins[k].t <= t) {
          g.advanceTo(ins[k].t);
          if (g.waitingGate !== null && ins[k].t >= g.gateTime(g.waitingGate)) queued += 1;
          expect(g.input(ins[k].lane, ins[k].t)).toBe(true);
          k++;
        }
        g.advanceTo(t);
        if (g.waitingGate !== null) {
          waited += 1;
          expect(g.hasGate(g.waitingGate)).toBe(false);
          expect(g.now).toBeLessThan(g.gateTime(g.waitingGate));
          expect(g.heldTime(t)).toBe(Math.min(t, g.gateTime(g.waitingGate)));
          expect(() => g.gate(g.waitingGate!)).toThrow(GateNotReadyError);
        }
      }
      // 終わっていなければ残りを届ける
      while (!g.isOver()) {
        for (let i = feed.contiguous, n = 0; n < 50; i++, n++) feed.push(src.get(i));
        g.advanceTo(LIMIT);
      }
      expect(waited).toBeGreaterThan(0);
      expect(queued).toBeGreaterThan(0);
      expect(resultOf(g)).toEqual(resultOf(full));
    }
  });

  it('待っているゲートで終わったら、そのあとの入力は記録から消える（全部届いていたときと同じ）', () => {
    // 正解は全部右。入力しなければ 0・1・2 で外して、2 で終わる（バリア3、停止なしにする）
    const cfg = officialConfig();
    cfg.recovery = { pauseMs: 0 };
    const answers: Lane[] = [1, 1, 1, 1, 1];
    const full = createGame({ seed: 1, cfg, makeCourse: () => new FixedCourse(answers) });
    const tempo = new Tempo(cfg);
    const feed = new GateFeed();
    const src = new FixedCourse(answers);
    const g = new Game(cfg, feed, tempo);
    feed.push(src.get(0));
    feed.push(src.get(1));
    const T2 = g.gateTime(2);
    g.advanceTo(T2 + 500);
    expect(g.waitingGate).toBe(2);
    expect(g.now).toBe(T2 - 1);
    expect(g.stats.length).toBe(2);
    // 待っているあいだに入れる（ゲート2 の時刻より後）。受け付けて記録する
    expect(g.input(1, T2 + 100)).toBe(true);
    expect(g.input(1, T2 + 200)).toBe(false); // 同じレーン
    expect(g.input(0, T2 + 300)).toBe(true);
    expect(g.inputs.map((x) => x.t)).toEqual([T2 + 100, T2 + 300]);
    // ゲート2 が届く → 2 で外して終わる → 待っているあいだの入力は消える
    feed.push(src.get(2));
    g.advanceTo(T2 + 500);
    expect(g.isOver()).toBe(true);
    expect(g.inputs).toEqual([]);
    full.input(1, T2 + 100);
    full.input(0, T2 + 300);
    full.advanceTo(T2 + 500);
    expect(resultOf(g)).toEqual(resultOf(full));
  });

  it('待っているあいだの入力は、届いたあと時刻順にレーンへ入る（ゲートの時刻ちょうどの入力は次のゲート扱い）', () => {
    const cfg = officialConfig();
    const answers: Lane[] = [0, 1, 1, 0, 0];
    const src = new FixedCourse(answers);
    const feed = new GateFeed();
    const g = new Game(cfg, feed, new Tempo(cfg));
    const full = new Game(cfg, new FixedCourse(answers), new Tempo(cfg));
    feed.push(src.get(0));
    const T0 = g.gateTime(0);
    const plan: InputRecord[] = [
      { t: T0 + 200, lane: 1 },
      { t: g.gateTime(1), lane: 0 }, // ゲート1 ちょうど＝ゲート2 の入力
      { t: g.gateTime(1) + 300, lane: 1 },
    ];
    g.advanceTo(T0 + 100);
    for (const p of plan) {
      g.input(p.lane, p.t);
      full.input(p.lane, p.t);
    }
    expect(g.waitingGate).toBe(1);
    for (let i = 1; i < 5; i++) feed.push(src.get(i));
    const end = full.gateTime(3) + 10;
    g.advanceTo(end);
    full.advanceTo(end);
    expect(resultOf(g)).toEqual(resultOf(full));
    expect(g.stats[1].correct).toBe(true);
    expect(g.stats[2].correct).toBe(true);
  });

  it('記録の再生は、届き方によらず同じ（replay で照合できる）', () => {
    const seed = 21;
    const full = fullRun(seed, 1);
    const { g, feed, src } = streamed(seed);
    for (let i = 0; i < 400; i++) feed.push(src.get(i));
    for (const x of full.inputs) g.input(x.lane, x.t);
    g.advanceTo(LIMIT);
    const r = replay({ seed, cfg: officialConfig(), makeCourse: mc }, g.inputs);
    expect(r.score).toBe(full.summary().score);
    expect(r.gates).toBe(full.summary().gates);
  });
});

describe('feedUntil（サーバーが配る範囲）', () => {
  it('開始前は 0〜視界＋lead、走ると前進位置に合わせて増え、止まっている間は増えない', () => {
    const cfg = officialConfig();
    const g = createGame({ seed: 3, cfg, makeCourse: () => new FixedCourse([1, 1, 1, 1, 1, 1, 1, 1]) });
    const ahead = cfg.view.gatesAhead;
    expect(feedUntil(g, 0, 2)).toBe(ahead + 2);
    g.advanceTo(g.gateTime(0) + 1); // 0 で外して止まる
    expect(g.stops.length).toBe(1);
    const s = g.stops[0];
    expect(feedUntil(g, s.start + 10, 2)).toBe(feedUntil(g, s.end - 10, 2));
    g.advanceTo(g.gateTime(3));
    expect(feedUntil(g, g.gateTime(3), 2)).toBe(3 + ahead + 2);
  });

  it('Versus.feedUntil は席ごとの Game で計算する', () => {
    const cfg = officialConfig();
    const v = new Versus({ seed: 5, cfg, makeCourse: mc, players: [{ kind: 'human' }, { kind: 'cpu' }, { kind: 'cpu' }] });
    v.advanceTo(20_000);
    // 人の席（0）は入力していないので外して止まり、CPU の席より前進位置が遅れる
    const own = v.ownGame(0);
    expect(v.feedUntil(0, 20_000, 2)).toBe(feedUntil(own, 20_000, 2));
    expect(v.feedUntil(1, 20_000, 2)).toBeGreaterThan(v.feedUntil(0, 20_000, 2));
    expect(() => v.feedUntil(9, 0, 2)).toThrow(RangeError);
  });
});
