import { describe, expect, it } from 'vitest';
import { EARLY_EASY_READY, PLAYTEST_PATTERNS, applyPlaytest, playtestName, playtestPattern, playtestReady } from '../src/app/playtest.ts';
import { OFFICIAL_BEST_KEY, courseFactory, fitCourseToView, makeRecord, makeSpec, normalBestKey, prepareRun, specSummary } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { defaultConfig } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import { CourseGenerator, EARLY_EASY_DEFAULT, coursePreset } from '../src/course/index.ts';
import { DEFAULT_INTERVAL, applyInterval } from '../src/app/spacing.ts';

describe('試遊パターン（Q-26 の比較）', () => {
  it('① 既定は何も変えない。通常プレイは1つの設定だけで、保存済みのパターン・時間の間隔は使わない（2026-12-01）', () => {
    const s = defaultSettings();
    expect(s.playtest).toBe('default');
    const spec = makeSpec(s);
    // 時間の間隔「最初広め・加速強め」（ユーザー決定 2026-11-30）だけが入る
    expect(spec.cfg).toEqual(applyInterval(DEFAULT_INTERVAL, defaultConfig('standard')));
    expect(spec.courseCfg.early).toBeUndefined();
    expect(spec.bestKey).toBe(OFFICIAL_BEST_KEY);
    expect(OFFICIAL_BEST_KEY).toBe(normalBestKey('standard', 'mix', 'default', DEFAULT_INTERVAL));
    s.interval = 'now';
    s.playtest = 'barrier5';
    expect(makeSpec(s).cfg).toEqual(spec.cfg);
    expect(makeSpec(s).bestKey).toBe(OFFICIAL_BEST_KEY);
    expect(makeSpec(s).playtest).toBe('default');
  });

  it('② バリア5/5（開発者設定で遊ぶとき）：設定に上書きされ、自己ベストのキーが分かれる', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    const a = makeSpec(s);
    s.playtest = 'barrier5';
    const b = makeSpec(s);
    expect(b.cfg.barrier).toEqual({ initial: 5, max: 5 });
    expect(b.bestKey).not.toBe(a.bestKey);
    expect(normalBestKey('standard', 'mix', 'barrier5')).toContain('-pt-barrier5');
    const prep = prepareRun(b);
    expect(prep.ok).toBe(true);
    if (prep.ok) expect(prep.game.barrier).toBe(5);
    // 設定の既定は変えない
    expect(defaultConfig('standard').barrier).toEqual({ initial: 3, max: 3 });
  });

  it('開発者設定でもパターンが設定ハッシュに入る（開発者画面のバリアより優先）', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.dev.cfg.barrier = { initial: 2, max: 4 };
    const keys = new Set<string>();
    for (const p of PLAYTEST_PATTERNS) {
      s.playtest = p.id;
      const spec = makeSpec(s);
      keys.add(spec.bestKey);
      if (p.barrier) expect(spec.cfg.barrier).toEqual(p.barrier);
      else expect(spec.cfg.barrier).toEqual({ initial: 2, max: 4 });
    }
    expect(keys.size).toBe(PLAYTEST_PATTERNS.length);
    // 開発者設定そのものは書き換えない
    expect(s.dev.cfg.barrier).toEqual({ initial: 2, max: 4 });
  });

  it('③④ 序盤やさしめはコース設定に early を付ける（元の設定は変えない）', () => {
    const cfg = defaultConfig('standard');
    const course = coursePreset('ikimonoYomi');
    const r = applyPlaytest('barrier5EarlyEasy', cfg, course);
    expect(r.courseCfg.early).toBeDefined();
    expect(r.cfg.barrier).toEqual({ initial: 5, max: 5 });
    expect(course.early).toBeUndefined();
    expect(cfg.barrier).toEqual({ initial: 3, max: 3 });
  });

  it('序盤やさしめの準備ができるまで ③④ は選べず、保存値も ① に戻す', () => {
    expect(playtestReady(playtestPattern('barrier5'))).toBe(true);
    expect(playtestReady(playtestPattern('earlyEasy'), true)).toBe(true);
    expect(playtestReady(playtestPattern('earlyEasy'), false)).toBe(false);
    const loaded = normalizeSettings({ playtest: 'earlyEasy' }).playtest;
    expect(loaded).toBe(EARLY_EASY_READY ? 'earlyEasy' : 'default');
    expect(normalizeSettings({ playtest: 'barrier5' }).playtest).toBe('barrier5');
    expect(normalizeSettings({ playtest: 'zzz' }).playtest).toBe('default');
  });

  it('結果画面の設定要約と記録にパターンが入る（開発者設定で遊ぶとき）', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.playtest = 'barrier5';
    const spec = makeSpec(s, 1);
    const prep = prepareRun(spec);
    if (!prep.ok) throw new Error(prep.title);
    expect(specSummary(spec, prep.course)[0]).toBe(`試遊パターン：${playtestName('barrier5')}`);
    const rec = makeRecord(spec, prep.game, prep.course, { endReason: 'quit', pauses: [], presses: 0, day: '2026-11-29' });
    expect(rec.playtest).toBe('barrier5');
    expect(rec.cfg.barrier).toEqual({ initial: 5, max: 5 });
  });
});

describe('試遊パターン③④（序盤やさしめ）', () => {
  /** そのプレイ条件のコースの先頭 n 問 */
  const questions = (spec: ReturnType<typeof makeSpec>, n = 40) => {
    const tempo = new Tempo(spec.cfg);
    const c = new CourseGenerator({ seed: spec.seed, course: spec.courseCfg, levelOf: (i) => tempo.stateForGate(i) });
    return { sig: c.signature(), qs: Array.from({ length: n }, (_, i) => `${c.get(i).question}|${c.get(i).choices.join('/')}`) };
  };

  it('①②はコース設定に early を付けず、出題・コースの signature はプリセットそのままと同じ', () => {
    for (const pt of ['default', 'barrier5'] as const) {
      for (const dev of [false, true]) {
        const s = defaultSettings();
        s.playtest = pt;
        s.dev.enabled = dev;
        const spec = makeSpec(s, 77);
        expect(spec.courseCfg.early).toBeUndefined();
        const plain = { ...spec, courseCfg: fitCourseToView(coursePreset(spec.coursePresetId), spec.cfg) };
        expect(spec.courseCfg).toEqual(plain.courseCfg);
        expect(questions(spec)).toEqual(questions(plain));
      }
    }
  });

  it('通常プレイの自己ベストのキーは1つだけ（試遊パターン導入前と同じ形＋時間の間隔）', () => {
    expect(makeSpec(defaultSettings()).bestKey).toBe(normalBestKey('standard', 'mix', 'default', DEFAULT_INTERVAL));
    expect(makeSpec({ ...defaultSettings(), interval: 'now', tempo: 'long', coursePreset: 'tabemono', playtest: 'earlyEasy' }).bestKey).toBe(OFFICIAL_BEST_KEY);
    expect(normalBestKey('standard', 'mix')).not.toContain('-pt-');
    expect(normalBestKey('standard', 'ikimonoYomi')).toBe(`${normalBestKey('standard', 'mix').replace(/-mix$/, '')}-ikimonoYomi`);
  });

  it('③④を選べる。early が付き、自己ベストのキー・コースの signature が①②と分かれる', () => {
    expect(playtestReady(playtestPattern('earlyEasy'))).toBe(true);
    expect(normalizeSettings({ playtest: 'barrier5EarlyEasy' }).playtest).toBe('barrier5EarlyEasy');
    for (const dev of [true]) {
      const keys = new Set<string>();
      const sigs = new Set<string>();
      for (const p of PLAYTEST_PATTERNS) {
        const s = defaultSettings();
        s.dev.enabled = dev;
        s.playtest = p.id;
        const spec = makeSpec(s, 77);
        keys.add(spec.bestKey);
        sigs.add(questions(spec, 1).sig);
        if (p.earlyEasy) expect(spec.courseCfg.early).toEqual(EARLY_EASY_DEFAULT);
        expect(prepareRun(spec).ok, `${p.id} dev=${dev}`).toBe(true);
      }
      expect(keys.size).toBe(4);
      expect(sigs.size).toBe(2); // コースは「early なし（①②）」「あり（③④）」の2種類
    }
  });

  it('開発者設定の levels・minRecent が使われ、設定ハッシュに入る（通常プレイは既定値）', () => {
    const s = defaultSettings();
    s.playtest = 'earlyEasy';
    s.dev.early = { levels: 5, minRecent: 4 };
    // 通常プレイは ① 既定だけなので序盤やさしめは付かない
    expect(makeSpec(s).courseCfg.early).toBeUndefined();
    s.dev.enabled = true;
    const a = makeSpec(s);
    expect(a.courseCfg.early).toEqual({ levels: 5, minRecent: 4 });
    s.dev.early = { ...EARLY_EASY_DEFAULT };
    expect(makeSpec(s).bestKey).not.toBe(a.bestKey);
    // ①②では levels・minRecent を変えても設定ハッシュは変わらない
    for (const pt of ['default', 'barrier5'] as const) {
      s.playtest = pt;
      s.dev.early = { ...EARLY_EASY_DEFAULT };
      const k = makeSpec(s).bestKey;
      s.dev.early = { levels: 9, minRecent: 1 };
      expect(makeSpec(s).bestKey).toBe(k);
    }
    expect(normalizeSettings({ dev: { early: { levels: -3, minRecent: 99 } } }).dev.early).toEqual({ levels: 0, minRecent: 20 });
  });

  it('表示ゲート数に合わせて minRecent も広げ、実際の値が記録に入り replay で同じコースになる', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.playtest = 'barrier5EarlyEasy';
    expect(makeSpec(s).courseCfg.early).toEqual({ levels: 3, minRecent: 3 }); // 表示3では変わらない
    s.dev.cfg.view.gatesAhead = 6;
    const spec = makeSpec(s, 5);
    expect(spec.courseCfg.early).toEqual({ levels: 3, minRecent: 6 });
    expect(spec.courseCfg.history.avoidRecentQuestions).toBe(7);
    expect(s.dev.early.minRecent).toBe(3);
    const prep = prepareRun(spec);
    if (!prep.ok) throw new Error(prep.title);
    prep.game.advanceTo(prep.game.gateTime(4) + 1);
    const rec = JSON.parse(JSON.stringify(makeRecord(spec, prep.game, prep.course, { endReason: 'quit', pauses: [], presses: 0, day: '2026-11-29' })));
    expect(rec.courseCfg.early).toEqual({ levels: 3, minRecent: 6 });
    const again = courseFactory(rec.courseCfg)(rec.seed, new Tempo(rec.cfg), rec.cfg) as CourseGenerator;
    expect(again.signature()).toBe(rec.courseSignature);
    for (let i = 0; i < 30; i++) expect(again.get(i).question).toBe(prep.course.get(i).question);
  });
});
