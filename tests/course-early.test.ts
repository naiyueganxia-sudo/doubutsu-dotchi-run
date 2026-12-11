import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import {
  COURSE_PRESET_ORDER,
  CourseGenerator,
  EARLY_EASY_DEFAULT,
  checkCourseConfig,
  coursePreset,
  withEarlyEasy,
  type CourseConfig,
  type CourseLevelOf,
} from '../src/course/index.ts';
import { buildDataset, type Dataset } from '../src/data/index.ts';

const tempo = new Tempo(defaultConfig('standard'));
const levelOf: CourseLevelOf = (i) => tempo.stateForGate(i);
const EARLY_GATES = 3 * defaultConfig('standard').tempo.levelStepGates; // レベル0〜2

function run(course: CourseConfig, seed: number, n: number, lv: CourseLevelOf = levelOf, data?: Dataset) {
  const g = new CourseGenerator({ seed, course, levelOf: lv, data });
  return { g, gates: Array.from({ length: n }, (_, i) => g.get(i)) };
}
const view = (x: ReturnType<typeof run>['gates'][number]) => [x.question, x.choices, x.answerLane, x.meta.qDiff, x.meta.cDiff, x.meta.fallback];

describe('序盤やさしめ（course.early）', () => {
  it('既定のプリセットには付いていない（無効）', () => {
    for (const id of COURSE_PRESET_ORDER) expect('early' in coursePreset(id), id).toBe(false);
  });

  it('付けても levelOf が level を返さなければ効かず、出題はまったく同じ', () => {
    const qcOnly: CourseLevelOf = (i) => {
      const s = tempo.stateForGate(i);
      return { q: s.q, c: s.c };
    };
    for (const id of COURSE_PRESET_ORDER) {
      const a = run(coursePreset(id), 77, 80, qcOnly).gates.map(view);
      const b = run(withEarlyEasy(coursePreset(id)), 77, 80, qcOnly).gates.map(view);
      expect(b, id).toEqual(a);
    }
  });

  it('有効にすると設定ハッシュ（signature）が変わり、記録が分かれる', () => {
    for (const id of COURSE_PRESET_ORDER) {
      const off = run(coursePreset(id), 5, 1).g.signature();
      const on = run(withEarlyEasy(coursePreset(id)), 5, 1).g.signature();
      const on5 = run(withEarlyEasy(coursePreset(id), { levels: 5 }), 5, 1).g.signature();
      expect(on).not.toBe(off);
      expect(on5).not.toBe(on);
    }
  });

  it('withEarlyEasy は元の設定を変えず、仮値は levels 3・minRecent 3', () => {
    const c = coursePreset('ikimonoYomi');
    const e = withEarlyEasy(c);
    expect('early' in c).toBe(false);
    expect(e.early).toEqual({ levels: 3, minRecent: 3 });
    expect(EARLY_EASY_DEFAULT).toEqual({ levels: 3, minRecent: 3 });
  });

  it('全プリセット：序盤は問題が難易度1、序盤より後は通常どおり難易度2・3も出る', () => {
    for (const id of COURSE_PRESET_ORDER) {
      for (let s = 1; s <= 10; s++) {
        const { gates } = run(withEarlyEasy(coursePreset(id)), s * 17, 120);
        const early = gates.slice(0, EARLY_GATES);
        // 実データでは全ジャンル×表現に難易度1が4個以上あるので、序盤は必ず難易度1
        for (const g of early) expect(g.meta.qDiff, `${id}/seed${s}/gate${g.index}`).toBe(1);
        // 序盤でも、続く4ゲート（画面に同時に見える範囲）に同じ問題は出ない（minRecent 3）
        for (let i = 1; i < early.length; i++)
          expect(early.slice(Math.max(0, i - 3), i).map((g) => g.meta.questionId)).not.toContain(early[i].meta.questionId);
      }
      // 序盤の不正解は難易度1を狙う（難易度1の候補が無ければ上げる。魚へんのジャンルは全部が同じ部首なので2以上）
      const meanC = (c: CourseConfig) =>
        Array.from({ length: 10 }, (_, s) => run(c, s * 17, EARLY_GATES).gates)
          .flat()
          .reduce((t, g, _, all) => t + g.meta.cDiff / all.length, 0);
      expect(meanC(withEarlyEasy(coursePreset(id))), id).toBeLessThan(meanC(coursePreset(id)));
      const later = Array.from({ length: 10 }, (_, s) => run(withEarlyEasy(coursePreset(id)), s * 17, 120).gates.slice(EARLY_GATES)).flat();
      expect(later.some((g) => g.meta.qDiff >= 2), id).toBe(true);
    }
  });

  it('序盤より後のゲートは、レベルで決まる狙いの難易度に戻る（序盤の扱いはレベル < levels だけ）', () => {
    const lv: CourseLevelOf = () => ({ q: 3, c: 3, level: 3 }); // ずっとレベル3（levels 3 なら序盤ではない）
    const { gates } = run(withEarlyEasy(coursePreset('mix')), 9, 300, lv);
    const mean = gates.reduce((s, g) => s + g.meta.qDiff, 0) / gates.length;
    expect(mean).toBeGreaterThan(1.8);
  });

  describe('候補が足りないときの順序', () => {
    // 難易度1が2個（鮪・鰹）、難易度2が3個
    const d = buildDataset([
      {
        domain: 'いきもの',
        kind: '魚類',
        items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1], ['c', '鯖', 'さば', 2], ['e', '鯛', 'たい', 2], ['f', '鯉', 'こい', 2]],
      },
    ]);
    const base = () => {
      const c = coursePreset('ikimonoYomi');
      c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
      c.history.avoidRecentQuestions = 5;
      return c;
    };
    const lv0: CourseLevelOf = () => ({ q: 1, c: 1, level: 0 });

    it('無効なら直近を避けるために難易度2へ行く', () => {
      const { gates } = run(base(), 3, 100, lv0, d);
      expect(gates.some((g) => g.meta.qDiff === 2)).toBe(true);
      expect(gates.some((g) => g.meta.fallback.includes('adjust:recentAvoid'))).toBe(true);
    });

    it('有効なら難易度1の中で窓を縮めて再出題し、上の難易度には行かない', () => {
      const { gates } = run(withEarlyEasy(base(), { minRecent: 1 }), 3, 100, lv0, d);
      for (const g of gates) expect(g.meta.qDiff).toBe(1);
      // minRecent 1：2個を交互に出す。直前と同じは出ない、窓は 5→1 に縮む
      for (let i = 1; i < gates.length; i++) expect(gates[i].meta.questionId).not.toBe(gates[i - 1].meta.questionId);
      expect(gates.slice(2).every((g) => g.meta.fallback.includes('relax:recentRepeat:5→1'))).toBe(true);
    });

    it('minRecent より窓を縮められなければ上の難易度へ（minRecent 2、難易度1は2個）', () => {
      const { gates } = run(withEarlyEasy(base(), { minRecent: 2 }), 3, 100, lv0, d);
      expect(gates.some((g) => g.meta.qDiff === 2)).toBe(true);
      for (let i = 2; i < gates.length; i++)
        expect([gates[i - 1].meta.questionId, gates[i - 2].meta.questionId]).not.toContain(gates[i].meta.questionId);
    });

    it('難易度1が1つも無ければ通常の手順（難易度2以上）で出す', () => {
      const hard = buildDataset([
        { domain: 'いきもの', kind: '魚類', items: [['c', '鯖', 'さば', 2], ['e', '鯛', 'たい', 2], ['f', '鯉', 'こい', 3]] },
      ]);
      const { gates } = run(withEarlyEasy(base()), 3, 30, lv0, hard);
      expect(gates.length).toBe(30);
      expect(gates.every((g) => g.meta.qDiff >= 2)).toBe(true);
    });
  });

  it('設定の点検', () => {
    const bad = withEarlyEasy(coursePreset('ikimonoYomi'), { levels: -1, minRecent: 0.5 });
    expect(checkCourseConfig(bad).filter((x) => x.level === 'error').length).toBe(2);
    expect(checkCourseConfig(withEarlyEasy(coursePreset('ikimonoYomi'), { levels: 0 })).some((x) => x.level === 'warn')).toBe(true);
    expect(checkCourseConfig(withEarlyEasy(coursePreset('ikimonoYomi')))).toEqual([]);
  });
});
