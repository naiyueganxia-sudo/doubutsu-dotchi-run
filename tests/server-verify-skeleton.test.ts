import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import { decodeLog, encodeLog, replay } from '../src/core/replay.ts';
import { courseFactory, DATA_VERSION_STR } from '../src/app/run.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { CourseSkeleton } from '../src/course/plan.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { RANKING_VERSION, rankingSetup } from '../src/net/rankingTarget.ts';
import { skeletonFactory, verifyRun } from '../server/src/verify.ts';
import { playOfficial } from './ranking-helpers.ts';

/**
 * Q-41「軽い検証」：サーバーは問題の中身を作らず、コースの骨組み（CourseSkeleton）で再計算する。
 * 遊ぶ人は普通のコース（CourseGenerator）で遊ぶので、両方の結果が一致することを確かめる
 */

describe('軽い検証（骨組みのコースで再計算）', () => {
  it('サーバーの再計算は骨組みのコースを使う（問題を作らない）', () => {
    const { cfg, courseCfg } = rankingSetup();
    const src = skeletonFactory(courseCfg)(1, { stateForGate: () => ({ q: 1, c: 1, level: 0 }) } as never, cfg);
    expect(src).toBeInstanceOf(CourseSkeleton);
    expect(src.get(3).question).toBe('');
  });

  it('普通のコースで遊んだ記録を、骨組みで再計算しても同じ結果（予定と実際の難易度が違うゲートを含む）', () => {
    const { cfg, courseCfg } = rankingSetup();
    let mismatched = 0;
    let checked = 0;
    for (const seed of [11, 222, 3333, 44444, 0xfffffff0]) {
      for (const accuracy of [0.7, 0.9, 0.98]) {
        const g = playOfficial(seed, { rngSeed: seed + 1, accuracy, maxMs: 20 * 60 * 1000 });
        if (g.status !== 'over' || g.score <= 0) continue;
        const log = encodeLog(g.inputs)!;
        const full = replay({ seed, cfg, makeCourse: courseFactory(courseCfg), dataVersion: DATA_VERSION_STR }, decodeLog(log)!);
        const v = verifyRun(seed, log, g.score);
        const { game: _game, ...rest } = v as Extract<typeof v, { ok: true }>;
        expect(rest).toEqual({ ok: true, score: full.score, gates: full.gates, level: full.level, correct: full.correct, maxCombo: full.maxCombo, playMs: full.timeMs });
        expect(full.score).toBe(g.score);
        for (let i = 0; i < g.nextGate; i++) {
          const m = g.gate(i).meta;
          if (m.qDiff !== m.plannedQDiff || m.cDiff !== m.plannedCDiff) mismatched++;
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(10);
    expect(mismatched).toBeGreaterThan(0); // 予定と実際が違うゲートでも一致している
  });

  it('点数を1点でも変えた記録・入力を1つずらした記録は、骨組みでも見破る', () => {
    const g = playOfficial(777, { accuracy: 0.9 });
    const log = encodeLog(g.inputs)!;
    expect(verifyRun(777, log, g.score).ok).toBe(true);
    expect(verifyRun(777, log, g.score + 1)).toEqual({ ok: false, why: 'score' });
    const moved = g.inputs.map((p, i) => (i === Math.floor(g.inputs.length / 2) ? { ...p, lane: (1 - p.lane) as 0 | 1 } : p));
    expect(verifyRun(777, encodeLog(moved)!, g.score).ok).toBe(false);
  });

  it('版：ルール3・データ3・コース設定4（手元の古い記録は表から外れる）', () => {
    expect([RULE_VERSION, DATA_VERSION, COURSE_CONFIG_VERSION]).toEqual([3, 3, 4]);
    expect(RANKING_VERSION).toBe('r3-d3-c4');
  });
});
