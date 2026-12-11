import { describe, expect, it } from 'vitest';
import { officialConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import type { Game } from '../src/core/game.ts';
import { createGame, replay, type CourseFactory } from '../src/core/replay.ts';
import { FixedCourse } from '../src/core/stubCourse.ts';
import { simCourse } from '../sim/course.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/**
 * B/C の遊び比べ（同じシードで判定方式だけ変える）で、何が同じで何が変わるか。
 *
 * - 同じ：ゲート i の中身（問題・選択肢・正解の向き・難易度）と、ゲート i の速さ（通過間隔・レベル）。
 *   コースはシード・コース設定・ゲート番号のレベルだけで決まり、テンポもゲート番号だけで決まる（プレイヤーの動きに依存しない）
 * - 同じ：停止を除いたゲート時刻（gateTime − 停止の合計）
 * - 変わりうる：判定（正誤）→ ミス後の停止の有無 → それより後のゲートの時刻（停止 1回ぶん pauseMs ずれる）、バリア・報酬・得点・終わるゲート
 *   cfg.judge.mode を見るのは Game の判定だけ（lane の judgeAt と moveLate）
 */

const mc: CourseFactory = simCourse('mix');

function withMode(mode: 'B' | 'C'): GameConfig {
  const c = officialConfig();
  c.judge = { ...c.judge, mode };
  return c;
}

function contentOf(g: Game, i: number) {
  const x = g.gate(i);
  return JSON.stringify({ q: x.question, label: x.label, choices: x.choices, ans: x.answerLane, meta: x.meta });
}

describe('B/C の遊び比べ：同じシードで判定方式だけ変える', () => {
  it('ゲートの中身と速さはゲート番号ごとに同じ（遊び方が違っても）', () => {
    for (const seed of [11, 12, 13]) {
      // B を人のお手本で遊び、C は別のお手本で遊ぶ（遊び方も違う）
      const b = createGame({ seed, cfg: withMode('B'), makeCourse: mc });
      playHumanLike(b, HUMANLIKES[0], seed, 30 * 60_000);
      const c = createGame({ seed, cfg: withMode('C'), makeCourse: mc });
      playHumanLike(c, HUMANLIKES[1], seed + 1, 30 * 60_000);
      for (let i = 0; i < 120; i++) {
        expect(contentOf(c, i)).toBe(contentOf(b, i));
        expect(c.tempo.stateForGate(i)).toEqual(b.tempo.stateForGate(i));
      }
      const n = Math.min(b.stats.length, c.stats.length);
      for (let i = 0; i < n; i++) {
        expect(c.stats[i].intervalMs).toBe(b.stats[i].intervalMs);
        expect(c.stats[i].level).toBe(b.stats[i].level);
        expect(c.stats[i].answerLane).toBe(b.stats[i].answerLane);
      }
    }
  });

  it('停止を除いた時刻は同じ。停止の数が分かれた後は、時刻が停止の差ぶんずれる', () => {
    const seed = 21;
    const b = createGame({ seed, cfg: withMode('B'), makeCourse: mc });
    playHumanLike(b, HUMANLIKES[1], seed, 30 * 60_000);
    // 同じ入力の列を C で再生
    const c = replay({ seed, cfg: withMode('C'), makeCourse: mc }, b.inputs).game;
    const pause = officialConfig().recovery.pauseMs;
    const stopsBefore = (g: Game, i: number) => g.stops.filter((s) => s.index < i).length;
    const n = Math.min(b.stats.length, c.stats.length);
    for (let i = 0; i < n; i++) {
      const baseB = b.stats[i].gateT - stopsBefore(b, i) * pause;
      const baseC = c.stats[i].gateT - stopsBefore(c, i) * pause;
      expect(baseC).toBe(baseB);
      if (stopsBefore(b, i) === stopsBefore(c, i)) expect(c.stats[i].gateT).toBe(b.stats[i].gateT);
    }
  });

  it('同じ入力でも判定が分かれる例：通過の直前に正解へ入れる（B は届かずミス→停止、C は正解）', () => {
    const answers: Lane[] = [1, 1, 1, 1];
    const make = (mode: 'B' | 'C') => {
      const g = createGame({ seed: 1, cfg: withMode(mode), makeCourse: () => new FixedCourse(answers) });
      g.input(1, g.gateTime(0) - 10);
      while (g.stats.length < 2) g.advanceTo(g.gateTime(g.nextGate));
      return g;
    };
    const b = make('B');
    const c = make('C');
    expect(b.stats[0].correct).toBe(false);
    expect(b.stats[0].moveLate).toBe(true);
    expect(c.stats[0].correct).toBe(true);
    expect(b.stops.length).toBe(1);
    expect(c.stops.length).toBe(0);
    // ゲート1 の時刻は停止ぶんずれるが、中身と速さは同じ
    expect(b.stats[1].gateT - c.stats[1].gateT).toBe(officialConfig().recovery.pauseMs);
    expect(b.stats[1].intervalMs).toBe(c.stats[1].intervalMs);
    expect(contentOf(b, 1)).toBe(contentOf(c, 1));
  });
});
