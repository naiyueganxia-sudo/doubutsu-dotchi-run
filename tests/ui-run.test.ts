import { describe, expect, it } from 'vitest';
import { ALL_PARAMS, getPath, normalizeConfig, parsePattern, statusFor } from '../src/app/params.ts';
import { buildCourseConfig, countsForBest, effectiveRecentN, makeSpec, normalBestKey, prepareRun, respec } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { defaultConfig, PARAM_STATUS } from '../src/core/config.ts';
import { keyToLane, swipeLane, tapLane } from '../src/input/map.ts';
import { computeLayout, depthScale, fadeIn, farFontInfo, fontAt } from '../src/render/projection.ts';
import { DEFAULT_INTERVAL, applyInterval } from '../src/app/spacing.ts';

describe('記録区分と自己ベスト', () => {
  it('通常プレイは1つの設定・1つのキー、開発者設定は別のキー', () => {
    const s = defaultSettings();
    s.tempo = 'long';
    s.coursePreset = 'mix';
    const a = makeSpec(s);
    expect(a.category).toBe('normal');
    // 通常プレイは1つの設定だけ（保存済みのテンポ long は使わない。2026-12-01）
    expect(a.bestKey).toBe(normalBestKey('standard', 'mix', 'default', DEFAULT_INTERVAL));
    expect(a.cfg).toEqual(applyInterval(DEFAULT_INTERVAL, defaultConfig('standard')));
    s.dev.enabled = true;
    const b = makeSpec(s);
    expect(b.category).toBe('dev');
    expect(b.bestKey).not.toBe(a.bestKey);
    expect(b.bestKey).toContain('-dev-');
  });

  it('開発者設定のシード固定・同じシードでの再挑戦', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.dev.seedFixed = true;
    s.dev.seed = 4242;
    expect(makeSpec(s).seed).toBe(4242);
    const r = respec(makeSpec(s));
    expect(r.sameSeed).toBe(true);
    expect(countsForBest(r, 'barrier')).toBe(false);
    expect(countsForBest(makeSpec(s), 'barrier')).toBe(true);
    expect(countsForBest(makeSpec(s), 'quit')).toBe(false);
  });

  it('正解方向の設定はコース設定に反映される', () => {
    expect(buildCourseConfig('ikimonoYomi', 'personality').direction.mode).toBe('personality');
    const c = buildCourseConfig('omakase', 'leftLean');
    expect(c.direction.mode).toBe('fixed');
    expect(c.direction.profile.label).toBe('左寄り');
    expect(buildCourseConfig('omakase', 'preset').direction.mode).toBe('personality');
  });
});

describe('同じ問題を避ける範囲（表示ゲート数に合わせる）', () => {
  it('N = max(設定の N, 表示ゲート数 + 1)', () => {
    expect(effectiveRecentN(5, 3)).toBe(5);
    expect(effectiveRecentN(5, 4)).toBe(5);
    expect(effectiveRecentN(5, 6)).toBe(7);
    expect(effectiveRecentN(0, 1)).toBe(2);
  });

  it('既定（N=5・表示3）では全プリセットで値が変わらない', () => {
    for (const course of ['ikimonoYomi', 'sakanaUmi', 'tabemono', 'emojiKanji', 'mix', 'omakase'] as const) {
      const s = defaultSettings();
      s.coursePreset = course;
      expect(makeSpec(s).courseCfg.history.avoidRecentQuestions).toBe(buildCourseConfig(course, 'preset').history.avoidRecentQuestions);
    }
  });

  it('開発者設定で表示ゲート数を増やすと、実際の N と設定ハッシュ（自己ベストのキー）が変わる', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    const a = makeSpec(s);
    s.dev.cfg.view.gatesAhead = 6;
    const b = makeSpec(s);
    expect(a.courseCfg.history.avoidRecentQuestions).toBe(5);
    expect(b.courseCfg.history.avoidRecentQuestions).toBe(7);
    expect(b.bestKey).not.toBe(a.bestKey);
    expect(respec(b).courseCfg.history.avoidRecentQuestions).toBe(7);
    // 元のプリセットは書き換えない
    expect(buildCourseConfig(s.dev.coursePreset, 'preset').history.avoidRecentQuestions).toBe(5);
  });
});

describe('開始前の確認', () => {
  it('全プリセット×テンポで先頭ゲートを作れる', () => {
    for (const tempo of ['short', 'standard', 'long'] as const) {
      for (const course of ['ikimonoYomi', 'sakanaUmi', 'tabemono', 'emojiKanji', 'mix', 'omakase'] as const) {
        const s = defaultSettings();
        s.tempo = tempo;
        s.coursePreset = course;
        const p = prepareRun(makeSpec(s, 1234));
        expect(p.ok, `${tempo}/${course}`).toBe(true);
      }
    }
  });

  it('設定の矛盾は開始前に知らせる', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.dev.cfg.barrier.initial = 5;
    s.dev.cfg.barrier.max = 3;
    const p = prepareRun(makeSpec(s));
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.messages.join()).toContain('バリア');
  });

  it('候補が作れないコースは CourseGenerationError を画面向けの文にする', () => {
    const spec = makeSpec(defaultSettings(), 1);
    spec.courseCfg.genres.options = [{ id: 'x', label: 'x', answer: '哺乳類', distractor: '野菜 AND 哺乳類', relax: [] }];
    spec.courseCfg.distractor.useManual = false;
    spec.courseCfg.fallback.maxQuestionRedraws = 1;
    const p = prepareRun(spec);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.title).toContain('問題を作れません');
  });
});

describe('開発者画面の調整値', () => {
  it('config.ts の全項目に入力欄があり、PARAM_STATUS の状態が引ける', () => {
    const paths = ALL_PARAMS.map((p) => p.path);
    const leaves: string[] = [];
    const walk = (o: unknown, pre: string) => {
      if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) walk(v, pre ? `${pre}.${k}` : k);
      else leaves.push(pre);
    };
    walk(defaultConfig(), '');
    expect(paths.sort()).toEqual(leaves.sort());
    for (const p of paths) expect(statusFor(p), p).not.toBeNull();
    // PARAM_STATUS のどのキーも少なくとも1項目に当たる
    for (const key of Object.keys(PARAM_STATUS)) expect(paths.some((p) => statusFor(p)?.key === key), key).toBe(true);
    expect(statusFor('reward.step')?.key).toBe('reward.initialRequired/step');
    expect(statusFor('choiceLevelMax')?.status).toBe('proposal');
  });

  it('保存値の正規化：範囲外は丸め、不正な値は既定', () => {
    const c = normalizeConfig({ moveMs: 99999, judge: { mode: 'X', thresholdB: 0.3 }, levelUpPattern: ['speed', 'bogus'], view: { minFontPx: '18' } });
    expect(c.moveMs).toBe(1000);
    expect(c.judge.mode).toBe('B');
    expect(c.judge.thresholdB).toBe(0.3);
    expect(c.levelUpPattern).toEqual(defaultConfig().levelUpPattern);
    expect(getPath(c, 'view.minFontPx')).toBe(18);
    expect(parsePattern('速度→選択肢→速度→問題')).toEqual(['speed', 'choice', 'speed', 'question']);
    expect(parsePattern('速度,ほげ')).toBeNull();
    const s = normalizeSettings({ inputMode: 'swipe', dev: { enabled: true, seed: -1, cfg: { judge: { mode: 'C' } } } });
    expect(s.inputMode).toBe('swipe');
    expect(s.dev.enabled).toBe(true);
    expect(s.dev.cfg.judge.mode).toBe('C');
    expect(s.dev.seed).toBe(4294967295);
    expect(normalizeSettings('garbage')).toEqual(defaultSettings());
  });
});

describe('入力の変換', () => {
  it('キー：矢印と A/D、リピートと修飾キーは無視', () => {
    expect(keyToLane('ArrowLeft', false, false)).toBe(0);
    expect(keyToLane('KeyD', false, false)).toBe(1);
    expect(keyToLane('KeyD', true, false)).toBeNull();
    expect(keyToLane('KeyA', false, true)).toBeNull();
    expect(keyToLane('Space', false, false)).toBeNull();
  });
  it('タップ：左右半分', () => {
    expect(tapLane(10, 400)).toBe(0);
    expect(tapLane(199, 400)).toBe(0);
    expect(tapLane(200, 400)).toBe(1);
  });
  it('スワイプ：横に一定以上、縦より横が大きいとき', () => {
    expect(swipeLane(-30, 5, 28)).toBe(0);
    expect(swipeLane(40, -10, 28)).toBe(1);
    expect(swipeLane(20, 0, 28)).toBeNull();
    expect(swipeLane(30, 40, 28)).toBeNull();
  });
});

describe('疑似遠近', () => {
  const view = { gatesAhead: 3, focal: 1.6, minFontPx: 14 };
  const L = computeLayout(375, 740, view, { top: 80, bottom: 10 });
  it('遠いほど小さく、地平線に近づく', () => {
    expect(depthScale(0, 1.6)).toBe(1);
    expect(depthScale(1, 1.6)).toBeGreaterThan(depthScale(2, 1.6));
  });
  it('文字は最低サイズ未満にならない', () => {
    for (let d = 0; d <= 10; d += 0.5) expect(fontAt(L, L.choiceFont0, d)).toBeGreaterThanOrEqual(14);
    const f = farFontInfo(L);
    expect(f.clampedChoice).toBeGreaterThanOrEqual(14);
    expect(f.question).toBeCloseTo(L.qFont0 * depthScale(3, 1.6));
  });
  it('遠端でフェードイン、視界の外は描かない', () => {
    expect(fadeIn(3.01, 3)).toBe(0);
    expect(fadeIn(3, 3)).toBe(0);
    expect(fadeIn(2.8, 3)).toBeGreaterThan(0);
    expect(fadeIn(1, 3)).toBe(1);
  });
});
