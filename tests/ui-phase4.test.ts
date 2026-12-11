import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AutoQuality, FrameStats, fixedQuality, qualitySpec } from '../src/app/perf.ts';
import { makeSpec } from '../src/app/run.ts';
import { defaultBgSwitch, defaultPerf, defaultSettings, normalizeSettings, osReducedMotion } from '../src/app/settings.ts';
import { Sfx } from '../src/audio/sfx.ts';
import { PaletteBlender, genreSwitchesOften, lerpPalette, paletteFor } from '../src/render/palette.ts';

/**
 * Phase 4（見た目・音・操作。ユーザー決定 2026-12-10「ui-phase4-plan.md のおすすめをすべて」）。
 * 性能の表示と自動で軽くする仕組み・演出軽減の範囲と初期値・効果音の音量・効果音の追加・ジャンルがすぐ切り替わるときの背景・景色・ボタンの大きさと振動
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('設定（すべて仮値）', () => {
  it('既定：効果音の音量 1・ボタン ふつう・振動 ON・性能の表示 OFF・画質 自動・背景は「色はそのまま」(2問ごと以下)', () => {
    const d = defaultSettings();
    expect(d.sfxVolume).toBe(1);
    expect(d.buttonSize).toBe('normal');
    expect(d.vibrate).toBe(true);
    expect(d.perf).toEqual(defaultPerf());
    expect(d.perf).toEqual({ hud: false, quality: 'auto', windowMs: 3000, downMs: 22, workMs: 8 });
    expect(d.bgSwitch).toEqual(defaultBgSwitch());
    expect(d.bgSwitch).toEqual({ mode: 'keep', every: 2 });
  });

  it('演出軽減の初期値は OS の設定（読めない環境では OFF）。保存した値があればそちら', () => {
    expect(osReducedMotion()).toBe(false);
    expect(defaultSettings().reducedFx).toBe(false);
    expect(normalizeSettings({ reducedFx: true }).reducedFx).toBe(true);
    const g = globalThis as { matchMedia?: unknown };
    const keep = g.matchMedia;
    g.matchMedia = (q: string) => ({ matches: q.includes('reduce') });
    try {
      expect(osReducedMotion()).toBe(true);
      expect(defaultSettings().reducedFx).toBe(true);
      expect(normalizeSettings({}).reducedFx).toBe(true);
      expect(normalizeSettings({ reducedFx: false }).reducedFx).toBe(false);
    } finally {
      g.matchMedia = keep;
    }
  });

  it('おかしな値は範囲に収めるか既定に戻す', () => {
    const s = normalizeSettings({ sfxVolume: 3, buttonSize: 'huge', vibrate: 'yes', perf: { hud: true, quality: 'ultra', windowMs: 10, downMs: 1000, workMs: -5 }, bgSwitch: { mode: 'x', every: 99.4 } });
    expect(s.sfxVolume).toBe(1);
    expect(normalizeSettings({ sfxVolume: -1 }).sfxVolume).toBe(0);
    expect(normalizeSettings({ sfxVolume: 0.333 }).sfxVolume).toBe(0.33);
    expect(s.buttonSize).toBe('normal');
    expect(s.vibrate).toBe(true);
    expect(s.perf).toEqual({ hud: true, quality: 'auto', windowMs: 500, downMs: 100, workMs: 0 });
    expect(s.bgSwitch).toEqual({ mode: 'keep', every: 20 });
  });

  it('どれも条件・自己ベストのキー・ゲームの設定を変えない', () => {
    const s = defaultSettings();
    Object.assign(s, { sfxVolume: 0.2, buttonSize: 'large', vibrate: false, reducedFx: true });
    s.perf = { hud: true, quality: 'low', windowMs: 1000, downMs: 30, workMs: 4 };
    s.bgSwitch = { mode: 'follow', every: 5 };
    expect(makeSpec(s, 3).bestKey).toBe(makeSpec(defaultSettings(), 3).bestKey);
    expect(makeSpec(s, 3).cfg).toEqual(makeSpec(defaultSettings(), 3).cfg);
  });
});

describe('性能を測る（FrameStats・AutoQuality）', () => {
  it('平均・FPS・遅い5%・33ms 超の割合。250ms を超えるフレーム（タブの切り替えなど）は数えない', () => {
    const f = new FrameStats();
    expect(f.summary().frames).toBe(0);
    for (let i = 0; i < 95; i++) f.push(16);
    for (let i = 0; i < 5; i++) f.push(40);
    f.push(400);
    f.push(0);
    const s = f.summary();
    expect(s.frames).toBe(100);
    expect(s.avgMs).toBeCloseTo(17.2, 5);
    expect(s.fps).toBeCloseTo(1000 / 17.2, 5);
    expect(s.p95Ms).toBe(17);
    expect(s.slowRate).toBeCloseTo(0.05, 6);
    f.push(40);
    expect(f.summary().p95Ms).toBe(41);
    f.reset();
    expect(f.summary().frames).toBe(0);
  });

  it('自動の画質：窓ごとの平均が downMs を超え、処理も重い（workMs 以上）なら1段下げる。下げるだけで上げ直さない', () => {
    const q = new AutoQuality();
    const p = { windowMs: 1000, downMs: 22, workMs: 8 };
    expect(q.level).toBe(2);
    let down = 0;
    for (let i = 0; i < 70; i++) if (q.push(16.7, 12, p)) down++;
    expect(down).toBe(0);
    expect(q.level).toBe(2);
    for (let i = 0; i < 40; i++) if (q.push(30, 20, p)) down++;
    expect(down).toBe(1);
    expect(q.level).toBe(1);
    for (let i = 0; i < 200; i++) q.push(30, 20, p);
    expect(q.level).toBe(0);
    for (let i = 0; i < 500; i++) q.push(8, 4, p);
    expect(q.level).toBe(0);
  });

  it('処理が軽いのに間隔だけ長い（省電力モードの 30fps・ブラウザが描画を間引く）ときは下げない', () => {
    const q = new AutoQuality();
    const p = { windowMs: 1000, downMs: 22, workMs: 8 };
    for (let i = 0; i < 300; i++) q.push(33.3, 3, p);
    expect(q.level).toBe(2);
    for (let i = 0; i < 300; i++) q.push(70, 2, p);
    expect(q.level).toBe(2);
  });

  it('画質の段：高は画素の倍率2・景色すべて、中は1.5、低は1で雲と景色なし', () => {
    expect(qualitySpec(2)).toMatchObject({ dprCap: 2, clouds: true, scenery: true, decoDensity: 1 });
    expect(qualitySpec(1)).toMatchObject({ dprCap: 1.5, clouds: true, scenery: true });
    expect(qualitySpec(0)).toMatchObject({ dprCap: 1, clouds: false, scenery: false });
    expect([fixedQuality('high'), fixedQuality('mid'), fixedQuality('low')]).toEqual([2, 1, 0]);
  });
});

describe('背景（ジャンルがすぐ切り替わるコース・景色）', () => {
  it('「すぐ切り替わる」：毎問、または every 問ごと以下。固定・選択肢1つは切り替わらない', () => {
    expect(genreSwitchesOften({ mode: 'each' }, 3, 2)).toBe(true);
    expect(genreSwitchesOften({ mode: 'segment', every: 1 }, 3, 2)).toBe(true);
    expect(genreSwitchesOften({ mode: 'segment', every: 2 }, 3, 2)).toBe(true);
    expect(genreSwitchesOften({ mode: 'segment', every: 5 }, 3, 2)).toBe(false);
    expect(genreSwitchesOften({ mode: 'segment', every: 10 }, 3, 2)).toBe(false);
    expect(genreSwitchesOften({ mode: 'fixed' }, 3, 2)).toBe(false);
    expect(genreSwitchesOften({ mode: 'each' }, 1, 2)).toBe(false);
  });

  it('keep の間は、すぐでない setGenre を無視する（空・地面の色はそのまま）。最初の setGenre(…, true) は効く', () => {
    const b = new PaletteBlender('mammal');
    b.keep = true;
    b.setGenre('fish');
    for (let i = 0; i < 100; i++) b.update(50);
    expect(b.current.skyTop).toEqual(paletteFor('mammal').skyTop);
    b.setGenre('fish', true);
    expect(b.current.skyTop).toEqual(paletteFor('fish').skyTop);
    b.keep = false;
    b.setGenre('bug');
    for (let i = 0; i < 400; i++) b.update(50);
    expect(b.current.skyTop[0]).toBeCloseTo(paletteFor('bug').skyTop[0], 1);
  });

  it('ジャンルごとの空の景色：とり・けもの・しぜんは鳥、さかな・うみは泡、むし・やさいはちょうちょ、くだもの・は虫類は太陽。「全部」はなし', () => {
    for (const g of ['bird', 'mammal', 'ikimono', 'shizen']) expect(paletteFor(g).sky.birds).toBe(1);
    for (const g of ['fish', 'umi', 'uohen', 'seaCreature']) expect(paletteFor(g).sky.bubbles).toBe(1);
    for (const g of ['bug', 'veg']) expect(paletteFor(g).sky.butterflies).toBe(1);
    for (const g of ['fruit', 'tabemono', 'reptile']) expect(paletteFor(g).sky.sun).toBe(1);
    expect(Object.values(paletteFor('all').sky).every((v) => v === 0)).toBe(true);
    const half = lerpPalette(paletteFor('bird'), paletteFor('fish'), 0.5);
    expect(half.sky.birds).toBeCloseTo(0.5, 6);
    expect(half.sky.bubbles).toBeCloseTo(0.5, 6);
    expect(half.far.sea).toBeCloseTo(0.5, 6);
  });

  it('描画：演出軽減で背景の動きを止め、画質で雲・景色・飾りの数を変える。小物はゲートのジャンルの形と色', () => {
    const r = read('src/render/renderer.ts');
    expect(r).toContain('const motionMs = this.reducedMotion ? 0 : realMs;');
    expect(r).toContain('for (let k = 0; k < (this.q.clouds ? 4 : 0); k++) {');
    expect(r).toContain('if (this.q.scenery) drawSky(ctx, L.horizonY, W, pal, motionMs);');
    expect(r).toContain('this.dpr = Math.min(this.q.dprCap, window.devicePixelRatio || 1);');
    expect(r).toContain('drawDeco(ctx, dp.decoKind, x, y, size, dp, hash01(it.k, it.side + 2), motionMs);');
  });
});

describe('app・画面のつなぎ', () => {
  const app = read('src/app/app.ts');
  const title = read('src/ui/title.ts');
  const dev = read('src/ui/dev.ts');

  it('演出軽減：揺れ・フラッシュ・紙吹雪（effects）に加えて背景の動き・色の切り替えの速さ', () => {
    expect(app).toContain('this.renderer.reducedMotion = this.settings.reducedFx;');
    expect(app).toContain('this.renderer.palette.tauMs = this.settings.reducedFx ? 2500 : 900;');
    const fx = read('src/render/effects.ts');
    expect(fx).toContain('flash(color: string, ms: number): void {\n    if (this.reduced) return;');
    expect(fx).toContain('return this.reduced ? Math.max(1, Math.round(k * 0.3)) : k;');
  });

  it('音量：効果音は Sfx.volume、BGM は bgmVolume（別のつまみ）。タイトル画面に2つ', () => {
    expect(app).toContain('this.sfx.volume = this.settings.sfxVolume;');
    expect(app).toContain('this.bgm.setVolume(this.settings.bgmVolume);');
    expect(title).toContain("vol('f-sfx-volume', '効果音'");
    expect(title).toContain("vol('f-bgm-volume-title', 'BGM'");
    const s = new Sfx();
    s.volume = 2;
    expect(s.volume).toBe(1);
    s.volume = -1;
    expect(s.volume).toBe(0);
    s.volume = Number.NaN;
    expect(s.volume).toBe(1);
  });

  it('効果音を足した：一時停止・再開・結果・自己ベスト・対戦の1位・ほかの人の脱落', () => {
    for (const k of ['pause', 'resume', 'result', 'best', 'win', 'rivalOut']) expect(typeof (Sfx.prototype as unknown as Record<string, unknown>)[k]).toBe('function');
    expect(app).toContain("if (reason === 'manual') this.sfx.pause();");
    expect(app).toContain('if (isNew) this.sfx.best();');
    expect(app).toContain('this.sfx.win();');
    expect(app).toContain('this.sfx.rivalOut();');
  });

  it('振動：不正解と終了だけ・設定 OFF では鳴らさない・使えない端末では何もしない', () => {
    expect(app).toContain('if (!this.settings.vibrate) return;');
    expect(app).toContain('globalThis.navigator?.vibrate?.(ms);');
    expect(app.match(/this\.buzz\(/g)?.length).toBe(3);
  });

  it('ボタンの大きさ：.lane-btns.large。タイトル画面は「ボタン」操作のときだけ出す', () => {
    expect(app).toContain("this.elLaneBtns.classList.toggle('large', this.settings.buttonSize === 'large');");
    expect(read('src/ui/styles.css')).toContain('.lane-btns.large .lane-btn {');
    expect(title).toContain("s.inputMode === 'buttons'");
  });

  it('性能：プレイ中で画面が見えているときだけ測る。自動の画質は下げたらすぐ描画に反映。背景の keep はプレイの最初に決める', () => {
    expect(app).toContain("const playing = this.state === 'play' && document.visibilityState === 'visible';");
    expect(app).toContain("if (this.settings.perf.quality === 'auto' && this.autoQ.push(dt, work, this.settings.perf)) {");
    expect(app).toContain('this.measureFrame(now, dt, performance.now() - now);');
    expect(app.match(/this\.keepBackground\(spec\.courseCfg\);/g)?.length).toBe(2);
    expect(app).toContain('this.renderer.palette.keep = false;');
  });

  it('開発者画面：性能の表示・画質・自動のしきい値・背景の切り替え・効果音の音量', () => {
    for (const id of ['f-perf-hud', 'f-perf-quality', 'f-perf-window', 'f-perf-down', 'f-perf-work', 'f-bg-switch', 'f-bg-every', 'f-sfx-volume-dev']) expect(dev).toContain(`'${id}'`);
  });
});
