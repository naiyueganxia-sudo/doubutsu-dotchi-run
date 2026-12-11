import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OFFICIAL, OFFICIAL_BEST_KEY, makeSpec, normalBestKey } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { applyInterval } from '../src/app/spacing.ts';
import { defaultConfig } from '../src/core/config.ts';
import { coursePreset } from '../src/course/index.ts';
import { fitCourseToView } from '../src/app/run.ts';

/**
 * 一般のプレイヤーが遊ぶ設定は1つだけ（ユーザー決定 2026-12-01「一つの設定のみにしてランキング」）。
 * 標準テンポ・ミックス・① 既定・時間の間隔「最初広め・加速強め」・扉の距離 ×1.6・選択肢は扉の上部
 */

describe('通常プレイは1つの設定', () => {
  it('1つの設定の中身と自己ベストのキー', () => {
    expect(OFFICIAL).toEqual({ tempo: 'standard', coursePreset: 'mix', playtest: 'default', interval: 'ramp' });
    expect(OFFICIAL_BEST_KEY).toBe(normalBestKey('standard', 'mix', 'default', 'ramp'));
    const spec = makeSpec(defaultSettings(), 3);
    expect(spec).toMatchObject({ category: 'normal', tempoId: 'standard', coursePresetId: 'mix', playtest: 'default', interval: 'ramp', bestKey: OFFICIAL_BEST_KEY });
    expect(spec.cfg).toEqual(applyInterval('ramp', defaultConfig('standard')));
    expect(spec.courseCfg).toEqual(fitCourseToView(coursePreset('mix'), spec.cfg));
    expect(spec).toMatchObject({ gateSpacing: 1.6, choicePos: 'top' });
  });

  it('以前タイトルで選んだテンポ・コース・試遊パターン・時間の間隔・見た目が保存に残っていても、通常プレイは必ず同じ1つの設定', () => {
    const old = normalizeSettings({
      tempo: 'long',
      coursePreset: 'tabemono',
      playtest: 'barrier5EarlyEasy',
      interval: 'now',
      gateSpacing: 1.0,
      choicePos: 'bottom',
      gateTall: 0.5,
      animal: 'fox',
    });
    expect(old).toMatchObject({ tempo: 'long', coursePreset: 'tabemono', playtest: 'barrier5EarlyEasy', interval: 'now' }); // 保存値は読み込む（開発者画面で使える）
    const a = makeSpec(defaultSettings(), 8, () => 0);
    const b = makeSpec(old, 8, () => 0);
    expect(b.cfg).toEqual(a.cfg);
    expect(b.courseCfg).toEqual(a.courseCfg);
    expect(b.bestKey).toBe(OFFICIAL_BEST_KEY);
    expect(b.playtest).toBe('default');
    expect(b).toMatchObject({ gateSpacing: 1.6, choicePos: 'top', gateTall: a.gateTall });
    // 動物（見た目だけ）は選んだもの
    expect(b.animal).toBe('fox');
  });

  it('開発者設定で遊ぶと、比較用の選択（試遊パターン・見た目）が効き、記録は通常と別のキー（ランキングにも載らない区分）', () => {
    const s = normalizeSettings({ playtest: 'barrier5', gateSpacing: 1.3 });
    s.dev.enabled = true;
    const spec = makeSpec(s, 8);
    expect(spec.category).toBe('dev');
    expect(spec.cfg.barrier).toEqual({ initial: 5, max: 5 });
    expect(spec.gateSpacing).toBe(1.3);
    expect(spec.bestKey).toContain('-dev-');
    expect(spec.bestKey).not.toBe(OFFICIAL_BEST_KEY);
  });
});

describe('タイトル画面', () => {
  const src = readFileSync(new URL('../src/ui/title.ts', import.meta.url), 'utf8');
  it('テンポ・コース・試遊パターン・問題の間隔を選ばせない。自己ベストは1つのキー。ランキングの入口の場所がある', () => {
    for (const w of ['TEMPO_PRESETS', 'COURSE_PRESETS', 'playtestChips', 'spacingChips']) expect(src).not.toContain(w);
    expect(src).toContain('OFFICIAL_BEST_KEY');
    expect(src).toContain("id: 'ranking-slot'");
    expect(src).toContain('animalPicker');
    expect(src).toContain('INPUT_MODES');
  });
});
