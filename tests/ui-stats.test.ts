import { describe, expect, it } from 'vitest';
import { defaultAppTuning, normalizeAppTuning } from '../src/app/params.ts';
import { makeSpec, missList, prepareRun } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { ACCURACY_MIN_SAMPLES, accuracyFor, accuracyText, addAnswer, emptyStats, normalizeStats } from '../src/app/stats.ts';

describe('正解率の集計（組み合わせ単位）', () => {
  it('標本が少ないうちは「集計中」、足りたら％', () => {
    const st = emptyStats();
    expect(accuracyText(accuracyFor(st, 'p'))).toBe('集計中');
    for (let i = 0; i < ACCURACY_MIN_SAMPLES - 1; i++) addAnswer(st, 'p', i % 2 === 0);
    expect(accuracyFor(st, 'p')).toEqual({ kind: 'pending', n: ACCURACY_MIN_SAMPLES - 1 });
    addAnswer(st, 'p', false);
    // 4回（正解2）＋不正解1 → 2/5
    expect(accuracyFor(st, 'p')).toEqual({ kind: 'pct', n: 5, pct: 40 });
    expect(accuracyText(accuracyFor(st, 'p'))).toBe('正解率 40%');
    expect(accuracyFor(st, 'p', 6).kind).toBe('pending');
    expect(accuracyFor(st, 'other').kind).toBe('pending');
  });

  it('保存データの正規化：壊れた値は捨てる', () => {
    const st = normalizeStats({ pairs: { a: [5, 3], b: [2, 3], c: 'x', d: [0, 0], e: [4.7, 1.2] } });
    expect(st.pairs).toEqual({ a: [5, 3], e: [4, 1] });
    expect(normalizeStats(null).pairs).toEqual({});
  });

  it('ミス一覧には組み合わせのキーが入る（結果画面の正解率用）', () => {
    const prep = prepareRun(makeSpec(defaultSettings(), 3));
    if (!prep.ok) throw new Error(prep.title);
    const g = prep.game;
    // 何も押さずに進めて最初のミスまで
    g.advanceTo(g.gateTime(0) + 1);
    const m = missList(g.stats, (i) => prep.course.get(i));
    expect(m.length).toBeGreaterThan(0);
    expect(m[0].pairKey).toBe(prep.course.get(m[0].index).meta.pairKey);
  });
});

describe('正解率の表示設定', () => {
  it('既定はすべて OFF。保存値は場所ごとに読み込む', () => {
    expect(defaultSettings().accuracy).toEqual({ question: false, after: false, result: false });
    const s = normalizeSettings({ accuracy: { question: true, after: 'yes', result: true } });
    expect(s.accuracy).toEqual({ question: true, after: false, result: true });
    expect(normalizeSettings({}).accuracy).toEqual({ question: false, after: false, result: false });
  });

  it('「集計中」の標本数は開発者設定の画面側調整値（既定5）', () => {
    expect(defaultAppTuning().accuracyMinSamples).toBe(ACCURACY_MIN_SAMPLES);
    expect(normalizeAppTuning({ accuracyMinSamples: 0 }).accuracyMinSamples).toBe(1);
    expect(normalizeAppTuning({ accuracyMinSamples: 12 }).accuracyMinSamples).toBe(12);
  });
});
