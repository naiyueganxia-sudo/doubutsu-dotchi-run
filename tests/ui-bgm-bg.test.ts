import { describe, expect, it } from 'vitest';
import { BGM_DEFAULTS } from '../src/audio/bgm.ts';
import { Sfx } from '../src/audio/sfx.ts';
import { makeSpec } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { PaletteBlender, lerpPalette, paletteFor } from '../src/render/palette.ts';

/** BGM の組み込み（画面側の設定）と、新ジャンル「みのまわり」「しぜん」の背景 */

describe('BGM の設定（画面側）', () => {
  it('初期は ON・音量は BGM 担当の既定（0.5）。保存値は範囲に収める。条件・自己ベストのキーには入らない', () => {
    const d = defaultSettings();
    expect(d.bgmOn).toBe(true);
    expect(d.bgmVolume).toBe(BGM_DEFAULTS.volume);
    expect(normalizeSettings({ bgmOn: false, bgmVolume: 0.25 })).toMatchObject({ bgmOn: false, bgmVolume: 0.25 });
    expect(normalizeSettings({ bgmOn: 'x', bgmVolume: 9 })).toMatchObject({ bgmOn: true, bgmVolume: 1 });
    expect(normalizeSettings({ bgmVolume: -1 }).bgmVolume).toBe(0);
    const a = makeSpec(defaultSettings(), 5);
    const s = defaultSettings();
    s.bgmOn = false;
    s.bgmVolume = 0.1;
    const b = makeSpec(s, 5);
    expect(b.cfg).toEqual(a.cfg);
    expect(b.bestKey).toBe(a.bestKey);
  });

  it('効果音の AudioContext を BGM と共有する読み取り口（unlock 前は null）', () => {
    expect(new Sfx().audioContext).toBeNull();
  });
});

describe('新ジャンルの背景', () => {
  it('みのまわり＝街と公園（家・街並み）、しぜん＝空と山（針葉樹・山）。紫の「all」にはならない', () => {
    const all = paletteFor('all');
    const m = paletteFor('mawari');
    const z = paletteFor('shizen');
    expect(m).not.toBe(all);
    expect(z).not.toBe(all);
    expect(m.decoKind).toBe('house');
    expect(m.far).toEqual({ hills: 0, mountains: 0, town: 1, sea: 0, mesa: 0 });
    expect(z.decoKind).toBe('pine');
    expect(z.far).toEqual({ hills: 0, mountains: 1, town: 0, sea: 0, mesa: 0 });
    // 既存のジャンルは丘のまま
    for (const g of ['ikimono', 'mammal', 'tabemono', 'all']) expect(paletteFor(g).far).toEqual({ hills: 1, mountains: 0, town: 0, sea: 0, mesa: 0 });
    // Phase 4（2026-12-10）：さかな・うみは海、は虫類は岩山
    for (const g of ['fish', 'umi', 'uohen', 'seaCreature']) expect(paletteFor(g).far.sea).toBe(1);
    expect(paletteFor('reptile').far.mesa).toBe(1);
  });

  it('地平線の景色は重みで入れ替わる（途中は両方がうすく重なる）。色もゆっくり近づく', () => {
    const half = lerpPalette(paletteFor('ikimono'), paletteFor('shizen'), 0.5);
    expect(half.far.hills).toBeCloseTo(0.5, 6);
    expect(half.far.mountains).toBeCloseTo(0.5, 6);
    const b = new PaletteBlender('ikimono');
    b.setGenre('mawari');
    const p1 = b.update(300);
    expect(p1.far.town).toBeGreaterThan(0.2);
    expect(p1.far.town).toBeLessThan(0.4); // 0.3 秒ではまだ途中（tau 0.9 秒）
    for (let i = 0; i < 20; i++) b.update(300);
    expect(b.current.far.town).toBeGreaterThan(0.99);
  });
});
