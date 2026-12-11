import { describe, expect, it } from 'vitest';
import { configHash, makeRecord, makeSpec, normalBestKey, prepareRun, respec, spacingSummary, specSummary } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { DEFAULT_CHOICE_SIZE, DEFAULT_GATE_TALL_TOP, DEFAULT_GATE_TALL, DEFAULT_GATE_HEIGHT, DEFAULT_GATE_WIDTH, DEFAULT_GATE_SPACING, DEFAULT_INTERVAL, GATE_SPACINGS, applyInterval, gateSpacingId, gateSpacingName, normalizeGateHeight, normalizeGateSpacing } from '../src/app/spacing.ts';
import { defaultConfig } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import { computeLayout, depthScale, fadeIn, farFontInfo, gateBox, spacedView } from '../src/render/projection.ts';

/** 問題の間隔（扉の見た目の距離・時間の間隔）と扉の高さ。初期値は「もっと広め ×1.6」「最初広め・加速強め」（ユーザー決定 2026-11-30）・扉の高さ 1.4（仮値） */

/** 「今」の比較用（以前の初期値） */
function nowSettings() {
  const s = defaultSettings();
  s.gateSpacing = 1;
  s.interval = 'now';
  return s;
}

describe('初期値', () => {
  it('扉の距離 1.6・時間 最初広め・加速強め・扉の高さ 1.4。保存済みの選択はそちらを優先し、読み込みは範囲に収める', () => {
    const d = defaultSettings();
    expect(d).toMatchObject({ gateSpacing: 1.6, interval: 'ramp', gateHeight: 1.4 });
    expect([DEFAULT_GATE_SPACING, DEFAULT_INTERVAL, DEFAULT_GATE_HEIGHT]).toEqual([1.6, 'ramp', 1.4]);
    expect(normalizeSettings({})).toMatchObject({ gateSpacing: 1.6, interval: 'ramp', gateHeight: 1.4 });
    expect(normalizeSettings({ gateSpacing: 1, interval: 'now', gateHeight: 1 })).toMatchObject({ gateSpacing: 1, interval: 'now', gateHeight: 1 });
    expect(normalizeSettings({ gateSpacing: 1.3, interval: 'wide' })).toMatchObject({ gateSpacing: 1.3, interval: 'wide' });
    expect(normalizeSettings({ gateSpacing: 'x', interval: 'huge', gateHeight: null })).toMatchObject({ gateSpacing: 1.6, interval: 'ramp', gateHeight: 1.4 });
    expect(normalizeGateSpacing(99)).toBe(3);
    expect(normalizeGateSpacing(0)).toBe(0.5);
    expect(normalizeGateHeight(9)).toBe(2.5);
    expect(normalizeGateHeight(0.1)).toBe(0.6);
  });

  it('通常プレイの初期：標準は 2500→500ms・増分0.3、自己ベストのキーは -iv-ramp', () => {
    const spec = makeSpec(defaultSettings(), 77);
    expect(spec.cfg).toEqual(applyInterval('ramp', defaultConfig('standard')));
    expect(spec.cfg.tempo).toEqual({ initialIntervalMs: 2500, minIntervalMs: 500, levelStepGates: 10 });
    expect(spec.cfg.speedMultStep).toBe(0.3);
    expect(spec.bestKey).toBe(`${normalBestKey('standard', 'mix')}-iv-ramp`);
    expect(spec).toMatchObject({ gateSpacing: 1.6, gateHeight: 1.4, interval: 'ramp' });
  });

  it('保存済みの「今」・扉の距離 1.0 が残っていても、通常プレイは1つの設定（2026-12-01）。「今」の値そのものは以前と同じ', () => {
    const spec = makeSpec(nowSettings(), 77);
    expect(spec.cfg).toEqual(applyInterval('ramp', defaultConfig('standard')));
    expect(spec.bestKey).toBe(`${normalBestKey('standard', 'mix')}-iv-ramp`);
    expect(spec).toMatchObject({ gateSpacing: 1.6, interval: 'ramp', choicePos: 'top' });
    const c = defaultConfig('standard');
    expect(applyInterval('now', c)).toBe(c);
    expect(normalBestKey('standard', 'mix', 'default')).not.toContain('-iv-');
  });

  it('表示：1.0 の spacedView・扉の高さ 1.0 は元の遠近・配置と同じ', () => {
    const v = defaultConfig().view;
    expect(spacedView(v, 1)).toEqual(v);
    const a = computeLayout(375, 812, v, { top: 92, bottom: 10 });
    const b = computeLayout(375, 812, { ...spacedView(v, 1), doorScale: 1 }, { top: 92, bottom: 10 });
    expect(farFontInfo(b)).toEqual(farFontInfo(a));
    for (const d of [0, 1, 2.5]) expect(gateBox(b, d)).toEqual(gateBox(a, d));
  });
});

describe('扉の距離（描画だけ）', () => {
  it('どの距離でも、条件・設定ハッシュ・自己ベストのキー・出題・ゲート時刻は同じ', () => {
    const base = makeSpec(defaultSettings(), 42);
    const pa = prepareRun(base);
    if (!pa.ok) throw new Error(pa.title);
    pa.game.advanceTo(30_000);
    // 通常プレイは既定の見た目（保存済みの扉の距離は使わない）
    expect(makeSpec({ ...defaultSettings(), gateSpacing: 1.0 }, 42).gateSpacing).toBe(DEFAULT_GATE_SPACING);
    for (const dev of [true]) {
      for (const g of [...GATE_SPACINGS.map((x) => x.value), 2.2]) {
        const s = defaultSettings();
        s.dev.enabled = dev;
        const ref = makeSpec((() => { const r = defaultSettings(); r.dev.enabled = dev; return r; })(), 42);
        s.gateSpacing = g;
        const sp = makeSpec(s, 42);
        expect(sp.gateSpacing).toBe(g);
        expect(sp.cfg).toEqual(ref.cfg);
        expect(sp.courseCfg).toEqual(ref.courseCfg);
        expect(sp.bestKey).toBe(ref.bestKey);
        {
          const pa = prepareRun(ref);
          if (!pa.ok) throw new Error(pa.title);
          pa.game.advanceTo(30_000);
          const pb = prepareRun(sp);
          if (!pb.ok) throw new Error(pb.title);
          pb.game.advanceTo(30_000);
          expect(pb.course.signature()).toBe(pa.course.signature());
          for (let i = 0; i < 12; i++) {
            expect(pb.course.get(i).question).toBe(pa.course.get(i).question);
            expect(pb.game.gateTime(i)).toBe(pa.game.gateTime(i));
          }
        }
      }
    }
  });

  it('距離 d を k 倍にするのと focal を 1/k にするのは同じ。何ゲート先まで表示するかは変えない', () => {
    const v = defaultConfig().view;
    for (const k of [1.3, 1.6]) {
      const w = spacedView(v, k);
      expect(w.gatesAhead).toBe(v.gatesAhead);
      expect(w.minFontPx).toBe(v.minFontPx);
      for (const d of [-0.3, 0, 0.5, 1, 2, 3]) expect(depthScale(d, w.focal)).toBeCloseTo(depthScale(d * k, v.focal), 10);
    }
    // 広げるほど遠端の文字は小さくなるが、最低文字サイズより下にはしない
    const far = (k: number) => farFontInfo(computeLayout(375, 812, spacedView(v, k), { top: 92, bottom: 10 }));
    expect(far(1.6).question).toBeLessThan(far(1.3).question);
    expect(far(1.3).question).toBeLessThan(far(1).question);
    expect(far(1.6).clampedChoice).toBeGreaterThanOrEqual(v.minFontPx);
  });

  it('呼び名・記録・再挑戦', () => {
    expect(gateSpacingId(1.3)).toBe('wide');
    expect(gateSpacingName(1.6)).toBe('もっと広め（×1.6）');
    expect(gateSpacingName(1.2)).toBe('×1.2');
    const s = nowSettings();
    s.dev.enabled = true;
    s.gateSpacing = 1.3;
    const spec = makeSpec(s, 5);
    expect(respec(spec).gateSpacing).toBe(1.3);
    const prep = prepareRun(spec);
    if (!prep.ok) throw new Error(prep.title);
    const rec = makeRecord(spec, prep.game, prep.course, { endReason: 'quit', pauses: [], presses: 0, day: '2026-11-30' });
    expect(rec).toMatchObject({ gateSpacing: 1.3, gateHeight: 1.4, interval: 'now' });
    expect(spacingSummary(spec)).toBe('問題の間隔：扉の距離 広め（×1.3）・時間 開発者設定のテンポ');
  });
});

describe('時間の間隔（テンポ）', () => {
  it('広め：標準は 2500→600ms・10問ごと（開発者画面のテンポのプリセットで比べる）。設定ハッシュが分かれる', () => {
    // 通常プレイは1つの設定なので、比較は開発者設定のテンポに読み込んで行う
    const devWith = (iv: 'now' | 'wide') => {
      const s = defaultSettings();
      s.dev.enabled = true;
      s.gateSpacing = 1;
      s.dev.cfg = applyInterval(iv, defaultConfig('standard'));
      return makeSpec(s, 42);
    };
    const spec = devWith('wide');
    expect(spec.cfg.tempo).toEqual({ initialIntervalMs: 2500, minIntervalMs: 600, levelStepGates: 10 });
    const now = devWith('now');
    expect(configHash(spec.cfg, spec.courseCfg)).not.toBe(configHash(now.cfg, now.courseCfg));
    expect(spec.bestKey).not.toBe(now.bestKey);
    // キーの関数（以前の区分）も分かれたまま
    expect(normalBestKey('standard', 'mix', 'default', 'wide')).toBe(`${normalBestKey('standard', 'mix')}-iv-wide`);
    expect(normalBestKey('standard', 'mix', 'barrier5', 'wide')).not.toBe(normalBestKey('standard', 'mix', 'barrier5'));
    // 通過時刻は広がる（最初のゲートまでの時間・間隔）
    const pa = prepareRun(now);
    const pb = prepareRun(spec);
    if (!pa.ok || !pb.ok) throw new Error('prepare');
    expect(pb.game.gateTime(1) - pb.game.gateTime(0)).toBe(2500);
    expect(pa.game.gateTime(1) - pa.game.gateTime(0)).toBe(2000);
    expect(spacingSummary(spec)).toBe('問題の間隔：扉の距離 今（×1.0）・時間 開発者設定のテンポ');
  });

  it('短時間・長時間にも同じ比で効く（50ms 単位）。レベル上昇の間隔は変えない', () => {
    expect(applyInterval('wide', defaultConfig('short')).tempo).toEqual({ initialIntervalMs: 1900, minIntervalMs: 500, levelStepGates: 5 });
    expect(applyInterval('wide', defaultConfig('long')).tempo).toEqual({ initialIntervalMs: 3150, minIntervalMs: 700, levelStepGates: 15 });
    const c = defaultConfig('standard');
    applyInterval('wide', c);
    expect(c.tempo.initialIntervalMs).toBe(2000); // 元の設定は変えない
  });

  it('最初広め・加速強め：標準は 2500→500ms・増分0.3。Lv10 で今と同じ 1000ms、それ以降は今より速い。キーは -iv-ramp', () => {
    // 通常プレイ（1つの設定）がこれ
    const spec = makeSpec(defaultSettings(), 42);
    expect(spec.cfg.tempo).toEqual({ initialIntervalMs: 2500, minIntervalMs: 500, levelStepGates: 10 });
    expect(spec.cfg.speedMultStep).toBe(0.3);
    expect(spec.bestKey).toBe(`${normalBestKey('standard', 'mix')}-iv-ramp`);
    expect(new Set([spec.bestKey, normalBestKey('standard', 'mix', 'default', 'wide'), normalBestKey('standard', 'mix')]).size).toBe(3);
    // 速度以外の設定は今と同じ
    const now = defaultConfig('standard');
    expect({ ...spec.cfg, tempo: now.tempo, speedMultStep: now.speedMultStep }).toEqual(now);
    const a = new Tempo(now);
    const b = new Tempo(spec.cfg);
    expect(b.state(0).intervalMs).toBe(2500);
    expect(b.state(9).intervalMs).toBe(1000); // Lv10（速度上昇5回）
    expect(a.state(9).intervalMs).toBe(1000);
    for (const lv of [11, 15, 19, 23]) expect(b.state(lv).intervalMs).toBeLessThan(a.state(lv).intervalMs);
    for (const lv of [0, 2, 4, 6]) expect(b.state(lv).intervalMs).toBeGreaterThan(a.state(lv).intervalMs);
    // 速度上限：今は Lv30（速度上昇15回）、加速強めは Lv28（14回）
    expect(a.speedCapLevel()).toBe(29);
    expect(b.speedCapLevel()).toBe(27);
    expect(spacingSummary(spec)).toBe('問題の間隔：扉の距離 もっと広め（×1.6）・時間 最初広め・加速強め');
    // 短時間・長時間：最初×1.25（50ms 単位）・最短は今のまま・増分0.3
    for (const [t, init, min] of [['short', 1900, 400], ['long', 3150, 600]] as const) {
      const c = applyInterval('ramp', defaultConfig(t));
      expect(c.tempo).toMatchObject({ initialIntervalMs: init, minIntervalMs: min, levelStepGates: defaultConfig(t).tempo.levelStepGates });
      expect(c.speedMultStep).toBe(0.3);
    }
    expect(normalizeSettings({ interval: 'ramp' }).interval).toBe('ramp');
  });

  it('開発者設定で遊ぶときは使わない（テンポは開発者画面の値）', () => {
    const a = defaultSettings();
    a.dev.enabled = true;
    const b = defaultSettings();
    b.dev.enabled = true;
    b.interval = 'ramp';
    const sa = makeSpec(a, 9);
    const sb = makeSpec(b, 9);
    expect(sb.cfg).toEqual(sa.cfg);
    expect(sb.bestKey).toBe(sa.bestKey);
    expect(sb.interval).toBe('now');
    expect(spacingSummary(sb)).toContain('開発者設定のテンポ');
  });
});

describe('扉の高さ（描画だけ）', () => {
  it('どの高さでも、条件・設定ハッシュ・自己ベストのキーは同じ。記録と要約に残る', () => {
    const a = makeSpec(defaultSettings(), 11);
    expect(makeSpec({ ...defaultSettings(), gateHeight: 2.5 }, 11).gateHeight).toBe(1.4); // 通常プレイは既定の見た目
    for (const gh of [0.6, 1, 1.4, 2.5]) {
      const s = defaultSettings();
      s.dev.enabled = true;
      s.gateHeight = gh;
      const b = makeSpec(s, 11);
      expect(b.gateHeight).toBe(gh);
      const ref = makeSpec({ ...defaultSettings(), dev: { ...defaultSettings().dev, enabled: true } }, 11);
      expect(b.cfg).toEqual(ref.cfg);
      expect(b.courseCfg).toEqual(ref.courseCfg);
      expect(b.bestKey).toBe(ref.bestKey);
      expect(a.category).toBe('normal');
    }
  });

  it('選択肢の板は倍率どおりに長く、文字は指定がなければ √倍（最低文字サイズは守る）', () => {
    const v = { ...spacedView(defaultConfig().view, 1.6) };
    const a = computeLayout(375, 812, { ...v, doorScale: 1 }, { top: 92, bottom: 10 });
    const b = computeLayout(375, 812, { ...v, doorScale: 1.4 }, { top: 92, bottom: 10 });
    for (const d of [0, 1, 2]) {
      expect(gateBox(b, d).doorH).toBeCloseTo(gateBox(a, d).doorH * 1.4, 6);
      expect(gateBox(b, d).y).toBe(gateBox(a, d).y);
    }
    expect(gateBox(b, 0).choiceFont).toBeCloseTo(gateBox(a, 0).choiceFont * Math.sqrt(1.4), 6);
    expect(gateBox(b, 3).choiceFont).toBeGreaterThanOrEqual(14);
    // 選択肢の文字の倍率を指定すれば、そちらを使う（板の高さとは別）
    const c = computeLayout(375, 812, { ...v, doorScale: 1.4, choiceScale: 1.3 }, { top: 92, bottom: 10 });
    expect(gateBox(c, 0).choiceFont).toBeCloseTo(gateBox(a, 0).choiceFont * 1.3, 6);
    expect(gateBox(c, 0).doorH).toBe(gateBox(b, 0).doorH);
  });

  /**
   * 低い扉（以前の形）：手前のゲートの札が、次のゲートの選択肢の文字（扉の中央±文字0.6）にかからない。
   * 遠端のフェードイン中（不透明度 0.6 未満）は除く
   */
  it('低い扉では、手前の札が次の扉の文字を隠さない（スマホ縦・PC横）', () => {
    const view = { ...spacedView(defaultConfig().view, DEFAULT_GATE_SPACING), doorScale: DEFAULT_GATE_HEIGHT, doorTall: 0, doorWidth: DEFAULT_GATE_WIDTH, choiceScale: 1.18 };
    for (const [W, H, top, bottom] of SCREENS) {
      const L = computeLayout(W, H, view, { top, bottom });
      for (let d = 0; d <= 2; d += 0.05) {
        if (fadeIn(d + 1, view.gatesAhead) < 0.6) continue;
        const near = gateBox(L, d);
        const far = gateBox(L, d + 1);
        const farTextBottom = far.doorTop + far.doorH / 2 + far.choiceFont * 0.6;
        expect(near.plateTop, `${W}x${H} d=${d.toFixed(2)}`).toBeGreaterThanOrEqual(farTextBottom);
        expect(near.plateBottom).toBeLessThanOrEqual(near.doorTop);
      }
    }
  });
});

const SCREENS = [
  [375, 812, 92, 10],
  [375, 667, 92, 10],
  [390, 844, 92, 96],
  [1280, 720, 70, 10],
  [1366, 768, 70, 10],
  [1920, 1080, 70, 10],
] as const;

describe('扉の形（縦長のドア・描画だけ）', () => {
  it('初期は高さ 0.74・幅 0.84・選択肢の文字 1.4・細い枠（壁なし）・窓 1。保存値の読み込みは範囲に収め、条件・キーは変えない', () => {
    expect([DEFAULT_GATE_TALL, DEFAULT_GATE_WIDTH, DEFAULT_CHOICE_SIZE]).toEqual([0.74, 0.84, 1.4]);
    expect(defaultSettings()).toMatchObject({ gateTall: 0.74, gateWidth: 0.84, choiceSize: 1.4, gateFrame: 'frame', gateWindow: 1, gateWallAlpha: 0, gatePost: 0.035, gateDoorAlpha: 1 });
    expect(normalizeSettings({ gateFrame: 'doors', gateWindow: 0 })).toMatchObject({ gateFrame: 'doors', gateWindow: 0 });
    expect(normalizeSettings({ gateFrame: 'tower', gateWindow: 7 })).toMatchObject({ gateFrame: 'frame', gateWindow: 1 });
    expect(normalizeSettings({ gateFrame: 'wall' }).gateFrame).toBe('frame'); // 以前の「白い壁」は枠として読む
    expect(normalizeSettings({ gateWallAlpha: 1, gatePost: 0.1, gateDoorAlpha: 0.5 })).toMatchObject({ gateWallAlpha: 1, gatePost: 0.1, gateDoorAlpha: 0.5 });
    expect(normalizeSettings({ gateWallAlpha: 3, gatePost: -1, gateDoorAlpha: 0 })).toMatchObject({ gateWallAlpha: 1, gatePost: 0, gateDoorAlpha: 0.3 });
    expect(normalizeSettings({ gateTall: 0, gateWidth: 1, choiceSize: 1 })).toMatchObject({ gateTall: 0, gateWidth: 1, choiceSize: 1 });
    expect(normalizeSettings({ gateTall: 9, gateWidth: 0.1, choiceSize: 5 })).toMatchObject({ gateTall: 0.95, gateWidth: 0.5, choiceSize: 1.6 });
    expect(normalizeSettings({ gateTall: 'x', gateWidth: null })).toMatchObject({ gateTall: 0.74, gateWidth: 0.84, choiceSize: 1.4 });
    expect(normalizeSettings({ gateAspect: 2 }).gateTall).toBe(0.74); // 以前の gateAspect は読み捨てる
    // 見た目の設定は開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）
    const a = makeSpec({ ...defaultSettings(), dev: { ...defaultSettings().dev, enabled: true } }, 3);
    const s = defaultSettings();
    s.dev.enabled = true;
    s.gateTall = 0;
    s.gateWidth = 0.6;
    s.choiceSize = 0.8;
    s.gateFrame = 'doors';
    s.gateWindow = 0.3;
    const b = makeSpec(s, 3);
    expect(b).toMatchObject({ gateTall: 0, gateWidth: 0.6, choiceSize: 0.8, gateFrame: 'doors', gateWindow: 0.3 });
    expect(b.cfg).toEqual(a.cfg);
    expect(b.bestKey).toBe(a.bestKey);
    expect(specSummary(a, null)).toContain('扉の形：枠（柱 0.035・壁 0.00）＋高さ 0.40・選択肢上・窓 1.00・幅 0.84・選択肢の板 ×1.4・文字 ×1.40（見た目だけ）');
  });

  const view = (tall: number, width = DEFAULT_GATE_WIDTH) => ({
    ...spacedView(defaultConfig().view, DEFAULT_GATE_SPACING),
    doorScale: DEFAULT_GATE_HEIGHT,
    doorTall: tall,
    doorWidth: width,
    choiceScale: DEFAULT_CHOICE_SIZE,
    wall: true,
    windowSize: 1,
    wallAlpha: 0,
    postWidth: 0.035,
  });

  it('高さ 0 は以前の低い扉（扉全体＝選択肢の板）。選択肢の面と文字の大きさは高さ・幅で変わらない', () => {
    const L0 = computeLayout(375, 812, view(0, 1), { top: 92, bottom: 10 });
    const L2 = computeLayout(375, 812, view(DEFAULT_GATE_TALL, 0.7), { top: 92, bottom: 10 });
    for (const d of [0, 1, 2]) {
      const a = gateBox(L0, d);
      const b = gateBox(L2, d);
      expect(a.fullH).toBe(a.doorH);
      // 選択肢の面と文字の大きさは同じ。看板は、縦長では壁の上部、低い扉では選択肢の板のすぐ上
      for (const k of ['doorTop', 'doorH', 'plateH', 'choiceFont', 'qFont'] as const) expect(b[k]).toBe(a[k]);
      expect(a.plateBottom).toBeLessThanOrEqual(a.doorTop);
      expect(b.plateTop).toBeLessThan(a.plateTop);
    }
  });

  it('高さと幅は別々：幅を変えても高さは同じ。高さは 縦の範囲×0.74（遠近どおり）。左右の扉のあいだに隙間', () => {
    for (const [W, H, top, bottom] of SCREENS) {
      const L = computeLayout(W, H, view(DEFAULT_GATE_TALL), { top, bottom });
      const Lw = computeLayout(W, H, view(DEFAULT_GATE_TALL, 0.6), { top, bottom });
      for (const d of [0, 0.5, 1, 2, 3]) {
        const b = gateBox(L, d);
        const laneW = b.half - b.post * 0.9;
        expect(gateBox(Lw, d).fullH).toBe(b.fullH);
        expect(b.doorW).toBeCloseTo(laneW * DEFAULT_GATE_WIDTH, 6);
        expect(b.fullH).toBeCloseTo(Math.max((L.playerY - L.horizonY) * 0.74 * b.s, b.plateH + Math.max(1, 3 * b.s) * 2 + b.doorH * 1.6), 6);
        // 上から 看板・扉（窓・選択肢の面）
        expect(b.fullTop).toBeLessThanOrEqual(b.plateTop);
        expect(b.plateBottom).toBeLessThan(b.doorFullTop);
        const gap = b.doorX[1] - (b.doorX[0] + b.doorW);
        expect(gap, `${W}x${H} d=${d}`).toBeGreaterThanOrEqual(laneW * 0.1);
        expect(b.doorX[0] + b.doorW).toBeLessThan(L.cx);
        expect(b.doorX[1]).toBeGreaterThan(L.cx);
      }
    }
    // 375×812 の1ゲート先で隙間 約20px
    const b1 = gateBox(computeLayout(375, 812, view(DEFAULT_GATE_TALL), { top: 92, bottom: 10 }), 1);
    expect(b1.doorX[1] - (b1.doorX[0] + b1.doorW)).toBeGreaterThan(18);
  });

  it('白い壁：道幅いっぱい（扉2枚を含む）。看板は壁の上部、扉はその下から。窓は扉の上の部分で、選択肢の面より上', () => {
    for (const [W, H, top, bottom] of [
      [375, 812, 92, 10],
      [375, 667, 92, 10],
      [1280, 720, 70, 10],
    ] as const) {
      const L = computeLayout(W, H, view(DEFAULT_GATE_TALL), { top, bottom });
      for (const d of [0, 1, 2]) {
        const b = gateBox(L, d);
        expect(b.wall).not.toBeNull();
        const w = b.wall!;
        expect(w.x).toBeLessThan(b.doorX[0]);
        expect(w.x + w.w).toBeGreaterThan(b.doorX[1] + b.doorW);
        expect(w.top).toBe(b.fullTop);
        expect(b.plateTop).toBeGreaterThan(w.top);
        expect(b.doorFullTop).toBeGreaterThan(b.plateBottom);
        expect(b.win.top).toBeGreaterThan(b.doorFullTop);
        expect(b.win.top + b.win.h).toBeLessThanOrEqual(b.doorTop);
        expect(b.win.h).toBeGreaterThan(0);
      }
    }
    // 窓の大きさ 0 は窓なし、0.5 は半分。壁なし（doors）では扉の上端＝ゲートの上端
    const half = gateBox(computeLayout(375, 812, { ...view(DEFAULT_GATE_TALL), windowSize: 0.5 }, { top: 92, bottom: 10 }), 1);
    const full = gateBox(computeLayout(375, 812, view(DEFAULT_GATE_TALL), { top: 92, bottom: 10 }), 1);
    expect(half.win.h).toBeCloseTo(full.win.h / 2, 6);
    expect(gateBox(computeLayout(375, 812, { ...view(DEFAULT_GATE_TALL), windowSize: 0 }, { top: 92, bottom: 10 }), 1).win.h).toBe(0);
    const nw = gateBox(computeLayout(375, 812, { ...view(DEFAULT_GATE_TALL), wall: false }, { top: 92, bottom: 10 }), 1);
    expect(nw.wall).toBeNull();
    expect(nw.plateTop).toBe(nw.fullTop); // 壁がなければ看板は扉の上にじかに渡す
    // 低い扉（高さ 0）には壁も窓も付けない
    const low = gateBox(computeLayout(375, 812, view(0), { top: 92, bottom: 10 }), 1);
    expect(low.wall).toBeNull();
    expect(low.win.h).toBe(0);
  });

  it('問題の看板は扉の上の壁に付けた横長の板：壁の端から端まで（扉だけのときは左右の扉の外側の端から端まで）', () => {
    for (const [W, H, top, bottom] of [
      [375, 812, 92, 10],
      [375, 667, 92, 10],
      [1280, 720, 70, 10],
    ] as const) {
      const L = computeLayout(W, H, view(DEFAULT_GATE_TALL), { top, bottom });
      const Ld = computeLayout(W, H, { ...view(DEFAULT_GATE_TALL), wall: false }, { top, bottom });
      for (const d of [0, 1, 2, 3]) {
        const b = gateBox(L, d);
        expect(b.beam).toEqual({ x: b.wall!.x, w: b.wall!.w, top: b.plateTop, h: b.plateH });
        // 看板は扉（窓）より上
        expect(b.beam!.top + b.beam!.h).toBeLessThanOrEqual(b.win.top);
        const c = gateBox(Ld, d);
        expect(c.beam!.x).toBeCloseTo(c.doorX[0], 6);
        expect(c.beam!.x + c.beam!.w).toBeCloseTo(c.doorX[1] + c.doorW, 6);
      }
    }
    // 低い扉は以前の札（帯なし）
    expect(gateBox(computeLayout(375, 812, view(0), { top: 92, bottom: 10 }), 1).beam).toBeNull();
  });

  /**
   * 先の問題が読めるか（指示書「視界内の全問題表示」Q-07）：ゲートは奥から順にまるごと描くので、手前のゲートが奥を隠す。
   * 初期値（高さ 0.74・距離 1.6・3ゲート先まで表示）で、
   * - 次のゲート：看板の文字（中央±0.55×文字）が手前のゲートの上端より上に出ていて、選択肢の文字（中央±0.55×文字）が手前の窓の中（縦）にある
   * - 2つ先のゲート：選択肢は手前から1つ目のゲートの窓の中。看板は 2つ先が d≤2.0 にいるあいだは手前の上に出ている（それより奥は下の方が隠れはじめる）
   */
  it('初期値で、次のゲートの看板と選択肢が手前のゲートに隠れない（2つ先は選択肢と、d≤2.0 までの看板）', () => {
    const v = view(DEFAULT_GATE_TALL);
    for (const [W, H, top, bottom] of SCREENS) {
      const L = computeLayout(W, H, v, { top, bottom });
      const check = (dn: number, df: number, sign: boolean, label: string) => {
        const n = gateBox(L, dn);
        const f = gateBox(L, df);
        const tag = `${W}x${H} ${label} d=${dn.toFixed(2)}`;
        if (sign) {
          const m = f.plateTop + f.plateH / 2;
          expect(m + 0.55 * f.qFont, tag).toBeLessThanOrEqual(n.fullTop + 0.5);
        }
        const cy = f.doorTop + f.doorH / 2;
        expect(cy - 0.55 * f.choiceFont, tag).toBeGreaterThanOrEqual(n.win.top - 0.5);
        expect(cy + 0.55 * f.choiceFont, tag).toBeLessThanOrEqual(n.win.top + n.win.h + 0.5);
        // 横：奥の選択肢の中心は、手前の同じ側の扉の窓の中
        for (const lane of [0, 1] as const) {
          const fx = f.doorX[lane] + f.doorW / 2;
          expect(fx, tag).toBeGreaterThan(n.doorX[lane] + n.win.inset);
          expect(fx, tag).toBeLessThan(n.doorX[lane] + n.doorW - n.win.inset);
        }
      };
      for (let d = 0; d < 1; d += 0.02) {
        check(d, d + 1, true, '次');
        if (fadeIn(d + 2, 3) >= 0.6) check(d + 1, d + 2, d + 2 <= 2.0, '2つ先');
      }
    }
  });

  it('細い枠：柱は道の両端（道の半幅×0.035）。柱の太さ・壁の不透明さ・扉の不透明さは配置を変えない', () => {
    const L = computeLayout(375, 812, view(DEFAULT_GATE_TALL), { top: 92, bottom: 10 });
    const b = gateBox(L, 1);
    expect(b.wall!.post).toBeCloseTo(b.half * 0.035, 6);
    // 柱は扉にかからない
    expect(b.wall!.x + b.wall!.post).toBeLessThan(b.doorX[0]);
    expect(b.wall!.x + b.wall!.w - b.wall!.post).toBeGreaterThan(b.doorX[1] + b.doorW);
    const L2 = computeLayout(375, 812, { ...view(DEFAULT_GATE_TALL), wallAlpha: 1, postWidth: 0.1, doorAlpha: 0.5 }, { top: 92, bottom: 10 });
    const c = gateBox(L2, 1);
    for (const k of ['fullTop', 'plateTop', 'doorTop', 'doorW', 'win'] as const) expect(c[k]).toEqual(b[k]);
    expect(c.wall!.post).toBeCloseTo(b.half * 0.1, 6);
  });

  describe('選択肢（回答）を扉の上部に置く形（初期）', () => {
    const top = (tall = DEFAULT_GATE_TALL_TOP) => ({ ...view(tall), choiceTop: true });

    it('初期は上・高さ 0.40。保存値の読み込み・条件やキーは変えない', () => {
      expect(defaultSettings()).toMatchObject({ choicePos: 'top', gateTallTop: 0.4, gateTall: 0.74 });
      expect(normalizeSettings({ choicePos: 'bottom', gateTallTop: 0.6 })).toMatchObject({ choicePos: 'bottom', gateTallTop: 0.6 });
      expect(normalizeSettings({ choicePos: 'side', gateTallTop: 5 })).toMatchObject({ choicePos: 'top', gateTallTop: 0.95 });
      const a = makeSpec(defaultSettings(), 4);
      const s = defaultSettings();
      s.choicePos = 'bottom';
      expect(makeSpec(s, 4).cfg).toEqual(a.cfg);
      expect(makeSpec(s, 4).bestKey).toBe(a.bestKey);
    });

    it('上から 看板・選択肢の面・窓（扉の下部）。選択肢の文字の大きさは下のときと同じ', () => {
      for (const [W, H, t, b] of SCREENS) {
        const L = computeLayout(W, H, top(), { top: t, bottom: b });
        const Lb = computeLayout(W, H, view(DEFAULT_GATE_TALL_TOP), { top: t, bottom: b });
        for (const d of [0, 1, 2]) {
          const g = gateBox(L, d);
          expect(g.choiceTop).toBe(true);
          expect(g.plateBottom).toBeLessThan(g.doorTop);
          expect(g.doorTop - g.plateBottom).toBeLessThan(g.plateH); // 問題のすぐ下
          expect(g.win.top).toBeGreaterThanOrEqual(g.doorTop + g.doorH);
          expect(g.win.top + g.win.h).toBeLessThanOrEqual(g.y);
          expect(g.choiceFont).toBe(gateBox(Lb, d).choiceFont);
          expect(g.doorH).toBe(gateBox(Lb, d).doorH);
        }
      }
    });

    /** 選択肢が上：次のゲートの看板・選択肢の文字が、手前のゲートの上端より上（6画面・d を 0.02 刻み） */
    it('初期（高さ 0.40）で、次のゲートの看板と選択肢が手前のゲートの上に出ていて読める', () => {
      for (const [W, H, t, b] of SCREENS) {
        const L = computeLayout(W, H, top(), { top: t, bottom: b });
        for (let d = 0; d < 1; d += 0.02) {
          const n = gateBox(L, d);
          const f = gateBox(L, d + 1);
          const tag = `${W}x${H} d=${d.toFixed(2)}`;
          expect(f.plateTop + f.plateH / 2 + 0.55 * f.qFont, tag).toBeLessThanOrEqual(n.fullTop + 0.5);
          expect(f.doorTop + f.doorH / 2 + 0.55 * f.choiceFont, tag).toBeLessThanOrEqual(n.fullTop + 0.5);
        }
      }
    });

    it('高さ 0.74 のまま選択肢を上にすると、次のゲートの選択肢が手前のゲートに隠れる（だから上のときは別の高さ）', () => {
      const L = computeLayout(375, 812, top(0.74), { top: 92, bottom: 10 });
      const n = gateBox(L, 0.5);
      const f = gateBox(L, 1.5);
      expect(f.doorTop + f.doorH / 2).toBeGreaterThan(n.fullTop);
    });
  });
});
