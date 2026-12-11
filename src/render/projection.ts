/**
 * 固定カメラの疑似遠近（DOM 非依存）。内部の距離（ゲート単位）と描画を分ける。
 * d = ゲート番号 − 前進位置（0 で動物の足元、正が前方）。
 * 拡大率 s(d) = focal / (focal + d)。遠いほど小さくなり、地平線に近づく。
 */

export interface ViewParams {
  gatesAhead: number;
  focal: number;
  minFontPx: number;
  /** 選択肢の板（扉の下の部分）の高さの倍率（描画だけ。省略時 1）。選択肢の文字は √倍 */
  doorScale?: number;
  /** ゲート全体の高さ（縦の範囲＝地平線から足元まで に対する割合。描画だけ。省略・0 なら選択肢の板だけの低い扉＝以前の形） */
  doorTall?: number;
  /** 扉の幅（レーン幅に対する割合。描画だけ。省略時 1）。左右の扉のあいだの隙間になる */
  doorWidth?: number;
  /** 選択肢の文字の倍率（描画だけ。省略時 √doorScale＝以前の扱い） */
  choiceScale?: number;
  /** 細い枠（柱2本と上の梁）に扉2枚をはめ込む形（縦長の扉のときだけ。描画だけ） */
  wall?: boolean;
  /** 枠の中の壁の不透明さ（0＝壁なし〜1＝白い壁。省略時 1） */
  wallAlpha?: number;
  /** 枠の柱の太さ（道の半幅に対する割合。省略時 0.035） */
  postWidth?: number;
  /** 扉の面の不透明さ（省略時 1） */
  doorAlpha?: number;
  /** 選択肢（回答）を扉の上部（問題の看板のすぐ下）に置く。窓は扉の下部。縦長の扉のときだけ（省略時 false＝選択肢は扉の下部・窓は上部） */
  choiceTop?: boolean;
  /** 窓の大きさ（扉の上の部分のうち透ける割合 0〜1。描画だけ。省略時 1） */
  windowSize?: number;
}

export interface Layout {
  W: number;
  H: number;
  portrait: boolean;
  cx: number;
  horizonY: number;
  /** 動物の足元（d=0）の y */
  playerY: number;
  /** d=0 での道の半幅 */
  roadHalf0: number;
  /** d=0 での扉の高さ */
  doorH0: number;
  /** d=0 での文字サイズ */
  qFont0: number;
  choiceFont0: number;
  labelFont0: number;
  animalR: number;
  view: ViewParams;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function computeLayout(W: number, H: number, view: ViewParams, insets: { top: number; bottom: number }): Layout {
  const portrait = W / H < 0.85;
  const cx = W / 2;
  const animalR = clamp(Math.min(W, H) * 0.075, 20, 46);
  const playerY = H - insets.bottom - animalR * 1.25;
  const horizonY = insets.top + H * (portrait ? 0.05 : 0.04);
  const roadHalf0 = portrait ? W * 0.56 : Math.min(W * 0.4, H * 0.72);
  const span = playerY - horizonY;
  // 文字の基準は道幅と縦の長さの小さいほう（横長の画面で看板が縦に重ならないように）
  const fontBase = Math.min(roadHalf0, span * 0.34);
  return {
    W,
    H,
    portrait,
    cx,
    horizonY,
    playerY,
    roadHalf0,
    doorH0: span * 0.085,
    qFont0: clamp(fontBase * 0.26, 24, 76),
    choiceFont0: clamp(fontBase * 0.2, 20, 60),
    labelFont0: clamp(fontBase * 0.1, 12, 28),
    animalR,
    view,
  };
}

/**
 * 扉の見た目の距離を spacing 倍にした表示設定（描画だけ。判定・時刻には使わない）。
 * 距離 d を k 倍するのは focal を 1/k にするのと同じ：f/(f+k·d) = (f/k)/((f/k)+d)。
 * 何ゲート先まで表示するか（gatesAhead）はゲート数のまま＝1問を読める時間は変わらない。遠くの扉はそのぶん小さくなる（最低文字サイズで止まる）
 */
export function spacedView(v: ViewParams, spacing: number): ViewParams {
  const k = Number.isFinite(spacing) && spacing > 0 ? spacing : 1;
  return { ...v, focal: v.focal / k };
}

export function depthScale(d: number, focal: number): number {
  const f = Math.max(0.05, focal);
  return f / Math.max(0.02, f + d);
}

/** 地面の高さ d の画面 y */
export function groundY(L: Layout, d: number): number {
  return L.horizonY + (L.playerY - L.horizonY) * depthScale(d, L.view.focal);
}

/** 扉の縦の長さの倍率（1 未満・不正値も受ける） */
export function doorScaleOf(L: Layout): number {
  const k = L.view.doorScale;
  return k !== undefined && Number.isFinite(k) && k > 0 ? k : 1;
}

/** 遠いほど小さくするが最低文字サイズ未満にはしない */
export function fontAt(L: Layout, base0: number, d: number): number {
  return Math.max(L.view.minFontPx, base0 * depthScale(Math.max(0, d), L.view.focal));
}

/** 遠端（視界の端）でのフェードイン。fadeLen ゲートかけて 0 → 1 */
export function fadeIn(d: number, gatesAhead: number, fadeLen = 0.35): number {
  if (d > gatesAhead) return 0;
  return clamp((gatesAhead - d) / fadeLen, 0, 1);
}

/**
 * ゲート1つの縦の配置（描画と重なりの確認で共有）。
 * 扉の高さ = max(遠近どおりの高さ, 選択肢の文字×1.65) × 扉の縦の長さの倍率。選択肢の文字は √倍率 で大きくする。
 * 看板（ラベル＋問題の1行）は扉のすぐ上。
 */
export function gateBox(L: Layout, d: number) {
  const k = doorScaleOf(L);
  const s = depthScale(d, L.view.focal);
  const y = groundY(L, d);
  const doorH = Math.max(L.doorH0 * s, fontAt(L, L.choiceFont0, d) * 1.65) * k;
  const doorTop = y - doorH;
  const ck = L.view.choiceScale !== undefined && Number.isFinite(L.view.choiceScale) && L.view.choiceScale > 0 ? L.view.choiceScale : Math.sqrt(k);
  const choiceFont = fontAt(L, L.choiceFont0 * ck, d);
  const qFont = fontAt(L, L.qFont0, d);
  const labelFont = fontAt(L, L.labelFont0, d);
  const pad = Math.max(3, qFont * 0.18);
  const plateH = qFont * 1.22 + pad * 0.6;
  const plateBottom = doorTop - Math.max(1, 3 * s);
  const plateTop = plateBottom - plateH;
  // 左右の扉（レーンの中央に置く）。縦長の扉は、選択肢の板の上に窓（ガラス）が続き、看板は扉の途中にかかる
  const half = L.roadHalf0 * s;
  const post = Math.max(3, half * 0.05);
  const laneW = half - post * 0.9;
  const centers: [number, number] = [L.cx - half + post * 0.5 + laneW / 2, L.cx + post * 0.4 + laneW / 2];
  const choiceTop = L.view.choiceTop === true;
  const tallFrac = L.view.doorTall !== undefined && Number.isFinite(L.view.doorTall) && L.view.doorTall > 0 ? Math.min(0.95, L.view.doorTall) : 0;
  let fullH = doorH;
  // 扉の幅はレーン幅 × doorWidth（高さとは別に決める）。残りが左右の扉のあいだの隙間と外側の余白
  const wk = L.view.doorWidth !== undefined && Number.isFinite(L.view.doorWidth) && L.view.doorWidth > 0 ? Math.min(1, L.view.doorWidth) : 1;
  const doorW = laneW * wk;
  const gapS = Math.max(1, 3 * s);
  const span = L.playerY - L.horizonY;
  if (tallFrac > 0) {
    // 高さ = 縦の範囲 × doorTall（遠近どおり）。看板・選択肢の面・窓（選択肢の面の 0.6 倍）が入る高さは必ず確保する。
    // 0.74 前後のとき、次のゲートの看板は手前のゲートの上に、次のゲートの選択肢は手前の窓の中に見える（docs: ui-phase3-report）
    // 選択肢が上のときは、看板＋選択肢の面＋窓（選択肢の面の 0.3 倍）が入る高さを確保する
    fullH = Math.max(span * tallFrac * s, plateH + gapS * 2 + doorH * (choiceTop ? 1.3 : 1.6));
  }
  const tallDoor = fullH > doorH + 0.5;
  const fullTop = y - fullH;
  const wall = tallDoor && L.view.wall === true;
  // 縦長の扉：上から「枠の上の余白・問題の看板（梁）・扉（窓＋選択肢の面）」。看板は枠の上の梁に付ける
  const wallTopMargin = wall ? fullH * 0.02 : 0;
  const signTop = tallDoor ? fullTop + wallTopMargin : plateTop;
  const doorFullTop = tallDoor ? signTop + plateH + gapS : fullTop;
  // 窓：扉の上の細い枠の下から、選択肢の面のすこし上まで。上から windowSize の割合
  const frame = Math.max(2, doorW * 0.08);
  const ws = L.view.windowSize !== undefined && Number.isFinite(L.view.windowSize) ? Math.min(1, Math.max(0, L.view.windowSize)) : 1;
  // 選択肢の面：下（既定の形）は地面から doorH。上（choiceTop）は扉の上端の枠の下から doorH
  const choiceY = tallDoor && choiceTop ? doorFullTop + frame * 0.4 : doorTop;
  // 窓：選択肢が下なら扉の上端から選択肢の面の上まで、選択肢が上なら選択肢の面の下から扉の下端まで。上から windowSize の割合
  const winTop = tallDoor && choiceTop ? choiceY + doorH + frame * 0.4 : doorFullTop + frame * 0.4;
  const winH = tallDoor ? Math.max(0, (choiceTop ? box_y(y, frame) : doorTop - frame * 0.4) - winTop) * ws : 0;
  return {
    s,
    y,
    doorH,
    /** 選択肢の面の上端（文字は doorTop + doorH/2） */
    doorTop: choiceY,
    /** 選択肢が扉の上部か */
    choiceTop: tallDoor && choiceTop,
    choiceFont,
    qFont,
    labelFont,
    pad,
    plateH,
    /** 問題の看板の上下（縦長の扉は壁の上部、低い扉は選択肢の板のすぐ上） */
    plateBottom: tallDoor ? signTop + plateH : plateBottom,
    plateTop: signTop,
    half,
    post,
    /** 扉1枚の幅 */
    doorW,
    /** 左右の扉の左端の x */
    doorX: [centers[0] - doorW / 2, centers[1] - doorW / 2] as [number, number],
    /** ゲート全体の高さ（壁があれば壁の高さ。縦長でなければ doorH と同じ） */
    fullH,
    fullTop,
    /** 縦長の扉か */
    tallDoor,
    /** 壁（道幅いっぱい）。なければ null */
    /** 枠（道幅より少し広い）。post は柱の太さ。なければ null */
    wall: wall
      ? { x: L.cx - half * 1.04, w: half * 2.08, top: fullTop, post: half * (L.view.postWidth !== undefined && Number.isFinite(L.view.postWidth) ? Math.max(0, L.view.postWidth) : 0.035) }
      : null,
    /** 扉の上端（壁があれば壁の上の余白ぶん下） */
    doorFullTop,
    /** 扉の枠の太さ */
    frame,
    /** 窓（各扉の上の部分。高さ 0 なら窓なし） */
    win: { top: winTop, h: winH, inset: frame },
    /**
     * 問題の看板（縦長の扉のとき）：扉の上の壁に付けた横長の看板。白い壁があれば壁の端から端まで、
     * なければ左右の扉の外側の端から端まで（扉2枚の上に渡した横木）。null なら以前の札（低い扉）
     */
    beam: tallDoor
      ? wall
        ? { x: L.cx - half * 1.04, w: half * 2.08, top: signTop, h: plateH }
        : { x: centers[0] - doorW / 2, w: centers[1] - centers[0] + doorW, top: signTop, h: plateH }
      : null,
  };
}

/** 扉の下端の内側（窓の下端） */
function box_y(y: number, frame: number): number {
  return y - frame * 0.4;
}

/** 開発者画面の計算表示：遠端（d=gatesAhead）の文字サイズ（最低サイズで切り上げる前と後） */
export function farFontInfo(L: Layout): { question: number; choice: number; clampedQuestion: number; clampedChoice: number } {
  const s = depthScale(L.view.gatesAhead, L.view.focal);
  const q = L.qFont0 * s;
  const ck = L.view.choiceScale !== undefined && Number.isFinite(L.view.choiceScale) && L.view.choiceScale > 0 ? L.view.choiceScale : Math.sqrt(doorScaleOf(L));
  const c = L.choiceFont0 * ck * s;
  return { question: q, choice: c, clampedQuestion: Math.max(L.view.minFontPx, q), clampedChoice: Math.max(L.view.minFontPx, c) };
}
