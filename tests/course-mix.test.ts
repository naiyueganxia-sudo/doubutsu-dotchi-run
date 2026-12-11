import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import { CourseGenerator, checkCourseConfig, coursePreset } from '../src/course/index.ts';
import { DEFAULT_DATASET, EXTRA_CONFUSERS, TAGS } from '../src/data/index.ts';

const tempo = new Tempo(defaultConfig('standard'));
const byId = new Map(DEFAULT_DATASET.concepts.map((c) => [c.id, c]));

function mixRun(seed: number, n: number) {
  const g = new CourseGenerator({ seed, course: coursePreset('mix'), levelOf: (i) => tempo.stateForGate(i) });
  return Array.from({ length: n }, (_, i) => g.get(i));
}

describe('ミックス（DATA_VERSION 3：問題の幅）', () => {
  it('すべての大分類が、ミックスのどれかのジャンルの正解条件になっている', () => {
    const answers = coursePreset('mix').genres.options.map((g) => g.answer);
    for (const t of TAGS.filter((x) => x.dim === 'domain')) expect(answers.some((a) => String(a).split(' OR ').includes(t.id)), t.id).toBe(true);
    expect(checkCourseConfig(coursePreset('mix'))).toEqual([]);
  });

  it('12シード×300ゲート：4ジャンルとも出て、同じ問題に再会するまでの平均は70ゲート以上、直近5以内の再出題なし', () => {
    const gaps: number[] = [];
    const genres = new Set<string>();
    let distinct100 = 0;
    for (let s = 1; s <= 12; s++) {
      const gates = mixRun(s * 7919, 300);
      const last = new Map<string, number>();
      for (const x of gates) {
        genres.add(x.meta.genre);
        const p = last.get(x.meta.questionId);
        if (p !== undefined) {
          gaps.push(x.index - p);
          expect(x.index - p, `seed${s}/gate${x.index}`).toBeGreaterThan(5);
        }
        last.set(x.meta.questionId, x.index);
      }
      distinct100 += new Set(gates.slice(0, 100).map((x) => x.meta.questionId)).size;
    }
    expect([...genres].sort()).toEqual(['ikimono', 'mawari', 'shizen', 'tabemono']);
    // DATA_VERSION 2（129概念・2ジャンル）では平均64ゲート・100問中の異なり70
    expect(gaps.reduce((a, b) => a + b, 0) / gaps.length).toBeGreaterThan(70);
    expect(distinct100 / 12).toBeGreaterThan(75);
  });
});

describe('紛らわしい組の追加（EXTRA_CONFUSERS）', () => {
  it('どの組も、両方向に同じ選択肢難易度で登録されている', () => {
    expect(EXTRA_CONFUSERS.length).toBeGreaterThan(50);
    for (const [a, b, d] of EXTRA_CONFUSERS) {
      expect(byId.get(a)?.confusers.find((x) => x.id === b)?.diff, `${a}→${b}`).toBe(d);
      expect(byId.get(b)?.confusers.find((x) => x.id === a)?.diff, `${b}→${a}`).toBe(d);
    }
  });

  it('組は同じ大分類の中だけ（ミックスの不正解候補は大分類で選ぶので、外の組は使われない）', () => {
    const domain = (id: string) => byId.get(id)!.tags[0];
    for (const [a, b] of EXTRA_CONFUSERS) expect(domain(a), `${a} / ${b}`).toBe(domain(b));
  });
});
