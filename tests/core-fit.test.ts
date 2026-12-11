import { describe, expect, it } from 'vitest';
import { officialConfig } from '../src/core/config.ts';
import { analyzeGame } from '../src/core/playtest.ts';
import { createGame } from '../src/core/replay.ts';
import { simCourse } from '../sim/course.ts';
import { calibrateAcc, fitPlayer } from '../sim/fit.ts';
import { PLAYERS, playOut, type PlayerModel } from '../sim/model.ts';

/**
 * Phase 5 順4 の準備：試遊の記録（1人・十数回）からモデルを合わせる手順が、
 * 答えのわかっているモデルの記録で、元の値をどのくらい当てられるか。
 */

const avg = PLAYERS.find((p) => p.id === 'average')!;
const mc = simCourse('mix');

function plays(p: PlayerModel, seeds: number[]) {
  return seeds.map((seed) => {
    const g = createGame({ seed, cfg: officialConfig(), makeCourse: mc });
    playOut(g, p, seed, 30 * 60_000);
    return analyzeGame(g);
  });
}

describe('fitPlayer：答えのわかっているモデルで確かめる', () => {
  it('1問ずつ読むモデル（16回）：読み方・正答率・読む時間がだいたい戻る', () => {
    const truth: PlayerModel = { ...avg, lookAhead: 1, pressLate: true };
    const ps = plays(truth, Array.from({ length: 16 }, (_, i) => 500 + i));
    const f = fitPlayer(ps, 3);
    expect(f.readsAhead).toBe(false);
    expect(f.model.lookAhead).toBe(1);
    expect(Math.abs(f.model.baseAcc - truth.baseAcc)).toBeLessThan(0.04);
    expect(Math.abs(f.model.readMedianMs - truth.readMedianMs) / truth.readMedianMs).toBeLessThan(0.25);
    expect(f.ci.baseAcc[0]).toBeLessThanOrEqual(f.ci.baseAcc[1]);
    expect(f.ci.baseAcc[0]).toBeLessThan(truth.baseAcc + 0.01);
    expect(f.ci.baseAcc[1]).toBeGreaterThan(truth.baseAcc - 0.01);
  });

  it('見えたら先に読むモデル：先読みと判定し、反応の時間を当てる', () => {
    const ps = plays(avg, Array.from({ length: 16 }, (_, i) => 500 + i));
    const f = fitPlayer(ps, 3);
    expect(f.readsAhead).toBe(true);
    expect(f.model.lookAhead).toBe(3);
    expect(Math.abs(f.model.motorMeanMs - avg.motorMeanMs)).toBeLessThan(40);
    expect(Math.abs(f.model.baseAcc - avg.baseAcc)).toBeLessThan(0.04);
  });

  it('同じ入力なら同じ結果（ブートストラップもシードで決まる）', () => {
    const ps = plays(avg, [1, 2, 3, 4]);
    expect(fitPlayer(ps, 3, { seed: 9 })).toEqual(fitPlayer(ps, 3, { seed: 9 }));
  });

  it('calibrateAcc：遊ばせたときの正解率が目標に合う', () => {
    const seeds = Array.from({ length: 30 }, (_, i) => 700 + i);
    const accOf = (p: PlayerModel) => {
      const ps = plays(p, seeds);
      return ps.reduce((a, x) => a + x.correct, 0) / ps.reduce((a, x) => a + x.perGate.length, 0);
    };
    const start: PlayerModel = { ...avg, lookAhead: 1, pressLate: true };
    const target = accOf(start);
    const c = calibrateAcc({ ...start, baseAcc: 0.8 }, target, accOf, 10);
    expect(Math.abs(c.accuracy - target)).toBeLessThan(0.005);
    // 合わせ込みは正答率に足す値（accShift）で行う：0.8 から始めて、元の 0.93 に戻る
    expect(Math.abs(c.model.baseAcc + (c.model.accShift ?? 0) - start.baseAcc)).toBeLessThan(0.02);
  });

  it('難易度ごとの正答率の表：0〜8 の9つ、0〜1 の範囲で、難しいほど下がる', () => {
    const ps = plays({ ...avg, lookAhead: 1 }, Array.from({ length: 8 }, (_, i) => 600 + i));
    const t = fitPlayer(ps, 3).model.accByDiff!;
    expect(t.length).toBe(9);
    for (let x = 0; x < t.length; x++) {
      expect(t[x]).toBeGreaterThanOrEqual(0);
      expect(t[x]).toBeLessThanOrEqual(1);
      if (x > 0) expect(t[x]).toBeLessThanOrEqual(t[x - 1]);
    }
  });

  it('モデルは表があれば表の正答率を使う（表が全部0なら全部外す）', () => {
    const zero: PlayerModel = { ...avg, accByDiff: [0, 0, 0, 0, 0, 0, 0, 0, 0] };
    const ps = plays(zero, [1, 2, 3]);
    for (const p of ps) expect(p.correct).toBe(0);
    const one: PlayerModel = { ...avg, baseAcc: 0, accByDiff: [1, 1, 1, 1, 1, 1, 1, 1, 1], accShift: 0 };
    const g = createGame({ seed: 5, cfg: officialConfig(), makeCourse: mc });
    playOut(g, one, 5, 3 * 60_000);
    expect(g.summary().miss).toBe(0);
  });
});

