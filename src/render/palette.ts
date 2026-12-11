/**
 * ジャンル（meta.genre）ごとの背景色。切り替えはゆっくり補間して、急な変化を避ける。
 * 背景は描画だけで、ゲート位置・判定に影響しない。
 */
export type RGB = readonly [number, number, number];
export type DecoKind = 'tree' | 'weed' | 'flower' | 'rock' | 'fruit' | 'house' | 'pine';

/** 地平線の景色。切り替えは重みの補間で、ふわっと入れ替わる（sea・mesa は Phase 4 で足した） */
export type FarKind = 'hills' | 'mountains' | 'town' | 'sea' | 'mesa';
export const FAR_KINDS: readonly FarKind[] = ['hills', 'mountains', 'town', 'sea', 'mesa'];
export type FarWeights = Readonly<Record<FarKind, number>>;
const far = (k: FarKind): FarWeights => Object.fromEntries(FAR_KINDS.map((x) => [x, x === k ? 1 : 0])) as unknown as FarWeights;
/**
 * 空の景色（Phase 4、ユーザー決定 2026-12-10「ジャンルごとの景色を Canvas で描き足す」。見た目は仮）。
 * birds＝鳥の群れ・bubbles＝泡・butterflies＝ちょうちょ・sun＝大きな太陽と光・none＝なし。重みで補間する
 */
export type SkyKind = 'none' | 'birds' | 'bubbles' | 'butterflies' | 'sun';
export const SKY_KINDS: readonly Exclude<SkyKind, 'none'>[] = ['birds', 'bubbles', 'butterflies', 'sun'];
export type SkyWeights = Readonly<Record<Exclude<SkyKind, 'none'>, number>>;
const sky = (k: SkyKind): SkyWeights => Object.fromEntries(SKY_KINDS.map((x) => [x, x === k ? 1 : 0])) as unknown as SkyWeights;

export interface Palette {
  skyTop: RGB;
  skyBottom: RGB;
  ground: RGB;
  road: RGB;
  roadAlt: RGB;
  edge: RGB;
  deco: RGB;
  decoAlt: RGB;
  decoKind: DecoKind;
  /** 地平線の景色（丘・山・街並み・海・岩山）の重み */
  far: FarWeights;
  /** 空の景色の重み */
  sky: SkyWeights;
}

const P = (
  skyTop: RGB,
  skyBottom: RGB,
  ground: RGB,
  road: RGB,
  roadAlt: RGB,
  edge: RGB,
  deco: RGB,
  decoAlt: RGB,
  decoKind: DecoKind,
  farKind: FarKind = 'hills',
  skyKind: SkyKind = 'none',
): Palette => ({ skyTop, skyBottom, ground, road, roadAlt, edge, deco, decoAlt, decoKind, far: far(farKind), sky: sky(skyKind) });

const PALETTES: Record<string, Palette> = {
  // けもの：草原
  mammal: P([120, 196, 255], [214, 240, 255], [126, 200, 110], [236, 214, 170], [226, 200, 152], [255, 250, 235], [70, 160, 80], [150, 105, 70], 'tree', 'hills', 'birds'),
  ikimono: P([120, 196, 255], [214, 240, 255], [126, 200, 110], [236, 214, 170], [226, 200, 152], [255, 250, 235], [70, 160, 80], [150, 105, 70], 'tree', 'hills', 'birds'),
  // とり：高い空
  bird: P([96, 170, 250], [236, 246, 255], [160, 214, 120], [240, 226, 190], [228, 212, 172], [255, 255, 245], [96, 180, 96], [240, 200, 90], 'tree', 'hills', 'birds'),
  // さかな・海：海辺
  fish: P([70, 170, 230], [190, 236, 250], [244, 222, 170], [120, 200, 220], [104, 186, 210], [240, 252, 255], [40, 150, 120], [250, 140, 120], 'weed', 'sea', 'bubbles'),
  seaCreature: P([60, 140, 220], [170, 220, 248], [236, 214, 160], [110, 180, 225], [96, 166, 214], [235, 248, 255], [60, 170, 140], [255, 150, 170], 'weed', 'sea', 'bubbles'),
  uohen: P([80, 160, 210], [200, 236, 245], [232, 220, 180], [126, 196, 214], [110, 182, 202], [240, 252, 255], [50, 150, 130], [250, 190, 110], 'weed', 'sea', 'bubbles'),
  umi: P([60, 150, 235], [180, 230, 250], [240, 220, 166], [112, 196, 232], [98, 182, 220], [240, 252, 255], [40, 160, 140], [255, 170, 140], 'weed', 'sea', 'bubbles'),
  // むし：花畑
  bug: P([150, 210, 255], [250, 240, 214], [150, 210, 100], [238, 218, 160], [228, 204, 140], [255, 250, 230], [240, 120, 170], [250, 210, 70], 'flower', 'hills', 'butterflies'),
  // は虫類：岩場
  reptile: P([150, 200, 220], [236, 230, 200], [170, 180, 110], [214, 196, 150], [202, 182, 134], [250, 245, 225], [150, 140, 120], [100, 150, 90], 'rock', 'mesa', 'sun'),
  // たべもの系：果樹園・畑
  fruit: P([255, 180, 150], [255, 236, 214], [150, 206, 110], [244, 214, 176], [234, 198, 156], [255, 248, 236], [80, 160, 80], [240, 90, 80], 'fruit', 'hills', 'sun'),
  veg: P([170, 216, 150], [244, 246, 214], [140, 190, 90], [214, 176, 130], [200, 160, 114], [250, 240, 220], [90, 170, 70], [250, 150, 60], 'flower', 'hills', 'butterflies'),
  tabemono: P([255, 196, 140], [255, 240, 210], [160, 206, 110], [244, 214, 170], [232, 198, 150], [255, 248, 236], [90, 170, 80], [250, 120, 90], 'fruit', 'hills', 'sun'),
  // みのまわり：街と公園（舗装の道・赤い屋根の家・遠くに街並み）
  mawari: P([140, 200, 250], [232, 244, 255], [150, 206, 128], [214, 214, 224], [200, 202, 214], [252, 252, 255], [236, 112, 104], [118, 168, 226], 'house', 'town'),
  // しぜん：空と山（土の道・針葉樹・遠くに雪の山）
  shizen: P([84, 164, 245], [222, 240, 255], [118, 190, 108], [226, 208, 166], [212, 192, 148], [250, 246, 230], [56, 138, 88], [236, 244, 250], 'pine', 'mountains', 'birds'),
  all: P([170, 150, 240], [236, 226, 255], [150, 200, 140], [234, 214, 190], [222, 200, 174], [255, 250, 240], [120, 120, 200], [250, 180, 90], 'tree'),
};

/**
 * ジャンルの切り替えが「すぐ」か（毎問、または every 問ごと以下）。そのコースでは背景の色を変えない（bgSwitch.mode 'keep'）。
 * policy はコース生成の SwitchPolicy（genres.policy）。fixed・options が1つなら切り替わらないので false
 */
export function genreSwitchesOften(policy: { mode: string; every?: number }, options: number, every: number): boolean {
  if (options <= 1) return false;
  if (policy.mode === 'each') return true;
  if (policy.mode === 'segment') return (policy.every ?? Infinity) <= every;
  return false;
}

export function paletteFor(genre: string): Palette {
  return PALETTES[genre] ?? PALETTES.all;
}

const mixN = (a: number, b: number, t: number) => a + (b - a) * t;
const mixC = (a: RGB, b: RGB, t: number): RGB => [mixN(a[0], b[0], t), mixN(a[1], b[1], t), mixN(a[2], b[2], t)];

export function lerpPalette(a: Palette, b: Palette, t: number): Palette {
  return {
    skyTop: mixC(a.skyTop, b.skyTop, t),
    skyBottom: mixC(a.skyBottom, b.skyBottom, t),
    ground: mixC(a.ground, b.ground, t),
    road: mixC(a.road, b.road, t),
    roadAlt: mixC(a.roadAlt, b.roadAlt, t),
    edge: mixC(a.edge, b.edge, t),
    deco: mixC(a.deco, b.deco, t),
    decoAlt: mixC(a.decoAlt, b.decoAlt, t),
    decoKind: t < 0.5 ? a.decoKind : b.decoKind,
    far: Object.fromEntries(FAR_KINDS.map((k) => [k, mixN(a.far[k], b.far[k], t)])) as unknown as FarWeights,
    sky: Object.fromEntries(SKY_KINDS.map((k) => [k, mixN(a.sky[k], b.sky[k], t)])) as unknown as SkyWeights,
  };
}

export function css(c: RGB, alpha = 1): string {
  const r = Math.round(c[0]);
  const g = Math.round(c[1]);
  const b = Math.round(c[2]);
  return alpha >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}

/** 背景色の追従（実時間で指数的に近づく）。急な変化を避ける */
export class PaletteBlender {
  current: Palette;
  private target: Palette;
  private targetId: string;
  /** 目標に 63% 近づくまでの時間（ms）。演出軽減のときは長くする（呼ぶ側が設定） */
  tauMs = 900;
  /**
   * ジャンルがすぐ切り替わるコースでは、空・地面・道の色と景色を最初のジャンルのままにする（ユーザー決定 2026-12-10。true の間は
   * immediate でない setGenre を無視する）。道ばたの小物は描画側がゲートごとのジャンルで描く
   */
  keep = false;

  constructor(genre: string) {
    this.current = paletteFor(genre);
    this.target = this.current;
    this.targetId = genre;
  }

  setGenre(genre: string, immediate = false): void {
    if (this.keep && !immediate) return;
    if (genre !== this.targetId) {
      this.targetId = genre;
      this.target = paletteFor(genre);
    }
    if (immediate) this.current = this.target;
  }

  update(dtMs: number): Palette {
    const k = 1 - Math.exp(-Math.max(0, dtMs) / this.tauMs);
    this.current = lerpPalette(this.current, this.target, k);
    if (k > 0 && this.current.decoKind !== this.target.decoKind) this.current = { ...this.current, decoKind: this.target.decoKind };
    return this.current;
  }
}
