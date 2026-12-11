import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/config.ts';
import { hashString } from '../src/core/rng.ts';
import { Tempo } from '../src/core/tempo.ts';
import {
  COURSE_CONFIG_VERSION,
  COURSE_PRESET_ORDER,
  CourseGenerator,
  FB,
  coursePreset,
  fallbackKind,
  summarizeFallback,
} from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';

const tempo = new Tempo(defaultConfig('short'));

function gatesOf(id: (typeof COURSE_PRESET_ORDER)[number], seed: number, n: number) {
  const g = new CourseGenerator({ seed, course: coursePreset(id), levelOf: (i) => tempo.stateForGate(i) });
  return Array.from({ length: n }, (_, i) => g.get(i));
}

describe('フォールバック記録の種類（adjust / relax / redraw）', () => {
  /**
   * 出題の並びの指紋（DATA_VERSION 3・COURSE_CONFIG_VERSION 4 で取り直した値。予定の難易度も含む）。
   * 問題・選択肢・正解レーン・概念ID・難易度が1つでも変われば一致しない。
   * データ版・設定版を上げたときは取り直す（版を上げずに並びが変わったらこのテストが落ちる）。
   */
  const FINGERPRINT: Record<string, string> = {
    ikimonoYomi: 'd0ccb5af',
    sakanaUmi: '421f9',
    tabemono: 'b89fb5cd',
    emojiKanji: 'cf7a6c64',
    mix: '8c361824',
    omakase: '6f5bfd82',
  };

  it.runIf(DATA_VERSION === 3 && COURSE_CONFIG_VERSION === 4)('ラベルを変えても、同じシードで問題・選択肢・正解レーンは変わらない', () => {
    for (const id of COURSE_PRESET_ORDER) {
      const rows: unknown[] = [];
      for (let s = 1; s <= 5; s++)
        for (const x of gatesOf(id, s * 1009, 120))
          rows.push([x.question, x.choices, x.answerLane, x.meta.questionId, x.meta.distractorId, x.meta.qDiff, x.meta.cDiff, x.meta.plannedQDiff, x.meta.plannedCDiff]);
      expect(hashString(JSON.stringify(rows)).toString(16), id).toBe(FINGERPRINT[id]);
    }
  });

  it('全プリセットの記録は、どれも adjust / relax / redraw のどれかで始まる', () => {
    const seen = new Set<string>();
    for (const id of COURSE_PRESET_ORDER)
      for (let s = 1; s <= 5; s++)
        for (const g of gatesOf(id, s * 31, 200))
          for (const f of g.meta.fallback) {
            expect(fallbackKind(f), f).not.toBeNull();
            seen.add(f.split(':').slice(0, 2).join(':'));
          }
    // 実データでは少なくとも難易度の調整は起きる
    expect(seen.has('adjust:cDiff')).toBe(true);
  });

  it('記録の文字列と分類', () => {
    expect(FB.qDiff(3, 2)).toBe('adjust:qDiff:3→2');
    expect(FB.cDiff(1, 3)).toBe('adjust:cDiff:1→3');
    expect(FB.recentAvoid()).toBe('adjust:recentAvoid');
    expect(FB.qDiffAny(3, 2)).toBe('relax:qDiffAny:3→2');
    expect(FB.tag(1, '果物')).toBe('relax:tag:1:果物');
    expect(FB.recentRepeat(5, 2)).toBe('relax:recentRepeat:5→2');
    expect(FB.redraw('kaki')).toBe('redraw:kaki');
    expect(fallbackKind('adjust:cDiff:3→2')).toBe('adjust');
    expect(fallbackKind('relax:tag:1:魚類 OR 海の生き物')).toBe('relax');
    expect(fallbackKind('redraw:a')).toBe('redraw');
    expect(fallbackKind('qDiff:3→2')).toBeNull();
    expect(summarizeFallback([])).toEqual({ adjust: false, shortage: false });
    expect(summarizeFallback(['adjust:cDiff:3→2', 'adjust:recentAvoid'])).toEqual({ adjust: true, shortage: false });
    expect(summarizeFallback(['redraw:a', 'adjust:cDiff:3→2'])).toEqual({ adjust: true, shortage: true });
    expect(summarizeFallback(['relax:tag:1:*'])).toEqual({ adjust: false, shortage: true });
  });
});
