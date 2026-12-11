import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import {
  COURSE_PRESET_ORDER,
  CourseGenerator,
  CoursePlan,
  CourseSkeleton,
  coursePreset,
  withEarlyEasy,
  type CourseConfig,
  type CourseLevelOf,
} from '../src/course/index.ts';

const TEMPOS = ['standard', 'short'] as const;
const lvOf = (t: (typeof TEMPOS)[number]): CourseLevelOf => {
  const tempo = new Tempo(defaultConfig(t));
  return (i) => tempo.stateForGate(i);
};
const configs = (id: (typeof COURSE_PRESET_ORDER)[number]): [string, CourseConfig][] => [
  ['既定', coursePreset(id)],
  ['序盤やさしめ', withEarlyEasy(coursePreset(id))],
];

describe('骨組み（CoursePlan・CourseSkeleton）', () => {
  it('全プリセット×テンポ×序盤やさしめ：生成器の正解レーン・予定の難易度は、骨組みと同じ', () => {
    for (const id of COURSE_PRESET_ORDER)
      for (const t of TEMPOS)
        for (const [name, cfg] of configs(id))
          for (let s = 1; s <= 4; s++) {
            const seed = s * 7919;
            const levelOf = lvOf(t);
            const g = new CourseGenerator({ seed, course: cfg, levelOf });
            const p = new CoursePlan({ seed, course: cfg, levelOf });
            const k = new CourseSkeleton({ seed, course: cfg, levelOf });
            for (let i = 0; i < 150; i++) {
              const a = g.get(i);
              const b = p.at(i);
              const where = `${id}/${t}/${name}/seed${seed}/gate${i}`;
              expect([a.answerLane, a.meta.plannedQDiff, a.meta.plannedCDiff], where).toEqual([b.answerLane, b.plannedQDiff, b.plannedCDiff]);
              const sk = k.get(i);
              expect([sk.answerLane, sk.meta.plannedQDiff, sk.meta.plannedCDiff, sk.meta.qDiff, sk.meta.cDiff], where).toEqual([
                b.answerLane,
                b.plannedQDiff,
                b.plannedCDiff,
                b.plannedQDiff,
                b.plannedCDiff,
              ]);
            }
            expect(g.directionProfile).toEqual(p.directionProfile);
          }
  });

  it('骨組みは順番に関係なく同じ値（あとから前のゲートを聞いても変わらない）', () => {
    const cfg = coursePreset('mix');
    const a = new CoursePlan({ seed: 3, course: cfg, levelOf: lvOf('standard') });
    const b = new CoursePlan({ seed: 3, course: cfg, levelOf: lvOf('standard') });
    const late = a.at(500);
    for (let i = 0; i <= 500; i++) b.at(i);
    expect(b.at(500)).toEqual(late);
    expect(a.at(10)).toEqual(b.at(10));
  });

  it('予定の値は、問題選びの設定（ジャンル・表現・直近を避ける窓・履歴）を変えても変わらない', () => {
    const base = coursePreset('mix');
    const other = coursePreset('mix');
    other.genres = coursePreset('tabemono').genres;
    other.reps = coursePreset('tabemono').reps;
    other.history.avoidRecentQuestions = 9;
    other.history.question.window = 100;
    const a = new CoursePlan({ seed: 11, course: base, levelOf: lvOf('standard') });
    const b = new CoursePlan({ seed: 11, course: other, levelOf: lvOf('standard') });
    for (let i = 0; i < 300; i++) expect(b.at(i)).toEqual(a.at(i));
  });

  it('序盤やさしめ：序盤は予定も1、序盤より後は付けないときと同じ値（乱数の消費が揃っている）', () => {
    const levelOf = lvOf('standard');
    for (const id of COURSE_PRESET_ORDER) {
      const off = new CoursePlan({ seed: 5, course: coursePreset(id), levelOf });
      const on = new CoursePlan({ seed: 5, course: withEarlyEasy(coursePreset(id)), levelOf });
      for (let i = 0; i < 200; i++) {
        const early = (levelOf(i).level ?? 99) < 3;
        if (early) expect([on.at(i).plannedQDiff, on.at(i).plannedCDiff]).toEqual([1, 1]);
        else expect(on.at(i)).toEqual(off.at(i));
        expect(on.at(i).answerLane).toBe(off.at(i).answerLane);
      }
    }
  });

  it('実際の難易度が予定と違うのは、フォールバックで難易度を変えたと記録したゲートだけ', () => {
    for (const id of COURSE_PRESET_ORDER)
      for (let s = 1; s <= 5; s++) {
        const g = new CourseGenerator({ seed: s * 31, course: coursePreset(id), levelOf: lvOf('standard') });
        for (let i = 0; i < 200; i++) {
          const m = g.get(i).meta;
          const qChanged = m.fallback.some((e) => e.startsWith('adjust:qDiff') || e.startsWith('relax:qDiffAny'));
          const cChanged = m.fallback.some((e) => e.startsWith('adjust:cDiff'));
          expect(m.qDiff !== m.plannedQDiff, `${id}/${i}/${m.fallback.join(',')}`).toBe(qChanged);
          expect(m.cDiff !== m.plannedCDiff, `${id}/${i}/${m.fallback.join(',')}`).toBe(cChanged);
        }
      }
  });

  it('予定の難易度は 1〜3、骨組みの問題文は空', () => {
    const k = new CourseSkeleton({ seed: 1, course: coursePreset('omakase'), levelOf: lvOf('short') });
    for (let i = 0; i < 300; i++) {
      const g = k.get(i);
      expect([1, 2, 3]).toContain(g.meta.plannedQDiff);
      expect([1, 2, 3]).toContain(g.meta.plannedCDiff);
      expect([g.question, ...g.choices, g.meta.genre]).toEqual(['', '', '', 'skeleton']);
    }
  });

  it('plan.ts は問題データ（src/data）を読み込まない（サーバーの起動を軽くする）', () => {
    const src = readFileSync(new URL('../src/course/plan.ts', import.meta.url), 'utf8');
    const imports = src.split('\n').filter((l) => l.startsWith('import '));
    for (const l of imports) expect(l).not.toMatch(/data\/|generator|presets|dataIndex/);
  });
});
