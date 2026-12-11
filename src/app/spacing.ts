import { cloneConfig, type GameConfig } from '../core/config.ts';
import type { EnumParam, NumParam } from './params.ts';

/**
 * 問題ごとの間隔を試遊で比べる切替（2026-11-30、ユーザーの試遊の感想「もう少し間隔が広い方がいいかも」）。
 * 初期値は今のまま。どれにするかは試遊のあとで決める（未確定）。
 * - 扉の距離：画面上のゲートとゲートの見た目の距離。描画だけで、判定・時刻・記録・設定ハッシュ・自己ベストの区分には入れない
 * - 時間の間隔：テンポの通過間隔を広げる。cfg.tempo に上書きするので、記録・設定ハッシュ・自己ベストのキーが分かれる
 */

// ---- 扉の距離（見た目だけ） ----

export type GateSpacingId = 'now' | 'wide' | 'wider';

export const GATE_SPACINGS: readonly { id: GateSpacingId; label: string; value: number }[] = [
  { id: 'now', label: '今', value: 1.0 },
  { id: 'wide', label: '広め', value: 1.3 },
  { id: 'wider', label: 'もっと広め', value: 1.6 },
];

/** 初期値は「もっと広め ×1.6」（2026-11-30 ユーザーが試遊して決定）。「今」「広め」は比較用に残す */
export const DEFAULT_GATE_SPACING = 1.6;

/** 開発者画面の欄（タイトルの「扉の距離」と同じ値を細かく変える） */
export const GATE_SPACING_PARAM: NumParam = { kind: 'num', path: 'gateSpacing', label: '扉の見た目の距離（1.0＝今。描画だけで判定・記録は変わらない）', min: 0.5, max: 3, step: 0.1, unit: '倍' };

export function normalizeGateSpacing(v: unknown): number {
  const n = typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) return DEFAULT_GATE_SPACING;
  return Math.round(Math.min(GATE_SPACING_PARAM.max, Math.max(GATE_SPACING_PARAM.min, n)) * 1000) / 1000;
}

export function gateSpacingId(v: number): GateSpacingId | null {
  return GATE_SPACINGS.find((g) => Math.abs(g.value - v) < 1e-6)?.id ?? null;
}

/** 呼び名（例「広め（×1.3）」、プリセット以外は「×1.2」） */
export function gateSpacingName(v: number): string {
  const id = gateSpacingId(v);
  const x = `×${v.toFixed(1)}`;
  return id ? `${GATE_SPACINGS.find((g) => g.id === id)!.label}（${x}）` : x;
}

// ---- 扉の高さ（見た目だけ） ----

/**
 * 扉（選択肢の板）の縦の長さの倍率（2026-11-30 ユーザー要望「扉の縦幅をもっと長く」）。描画だけ。
 * 初期値 1.4（Claude の見た目の判断・仮値）：扉の距離 ×1.6 と組み合わせて、手前の看板が次の扉の選択肢の文字にかからない上限が
 * 375×667〜1920×1080 で 1.5 前後。余裕を残して 1.4。選択肢の文字の大きさは choiceSize で別に決める
 */
export const DEFAULT_GATE_HEIGHT = 1.4;

export const GATE_HEIGHT_PARAM: NumParam = { kind: 'num', path: 'gateHeight', label: '選択肢の板（扉の下の部分）の高さ（1.0＝以前。描画だけ）', min: 0.6, max: 2.5, step: 0.1, unit: '倍' };

export function normalizeGateHeight(v: unknown): number {
  const n = typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) return DEFAULT_GATE_HEIGHT;
  return Math.round(Math.min(GATE_HEIGHT_PARAM.max, Math.max(GATE_HEIGHT_PARAM.min, n)) * 1000) / 1000;
}

// ---- 扉の形（縦長のドア。見た目だけ） ----

const num = (p: NumParam, d: number) => (v: unknown): number => {
  const n = typeof v === 'number' ? v : NaN;
  if (!Number.isFinite(n)) return d;
  return Math.round(Math.min(p.max, Math.max(p.min, n)) * 1000) / 1000;
};

/**
 * ゲート全体（壁・扉）の高さ：縦の範囲（地平線から足元まで）に対する割合。0 なら以前の低い扉（選択肢の板だけ）。
 * 上から「問題の看板（壁の上部）・扉の窓・選択肢の面」。ゲートは奥から順にまるごと描き、手前の壁・扉が奥を隠す（窓だけ透ける）。
 * 0.74（Claude の判断・仮値）：次のゲートの看板が手前のゲートの上に、次のゲートの選択肢が手前の窓の中に、どの画面でも隠れずに見える範囲
 * （0.73〜0.75）のまん中。高くすると次の看板の下が手前の壁に隠れ、低くすると次の選択肢が手前の看板に隠れる。
 * 以前の gateAspect（レーン幅の何倍か）は使わない（保存値は読み捨てる）
 */
export const DEFAULT_GATE_TALL = 0.74;
export const GATE_TALL_PARAM: NumParam = { kind: 'num', path: 'gateTall', label: 'ゲートの高さ・選択肢が下のとき（縦の範囲に対する割合。0＝以前の低い扉。描画だけ）', min: 0, max: 0.95, step: 0.01 };
export const normalizeGateTall = num(GATE_TALL_PARAM, DEFAULT_GATE_TALL);

/**
 * 扉の幅（レーン幅に対する割合）。高さとは別に決める。残りが左右の扉のあいだの隙間（2択がはっきり分かるように）。
 * 2026-11-30 ユーザーの感想「縦長はいいけど横幅がないのが嫌」→ 0.9。続けて参考画像（白い壁に扉2枚、扉のあいだと両端に壁が見える）を受けて 0.84
 * （Claude の判断・仮値。扉のあいだの壁がはっきり見えて、扉は大きいまま。スマホ縦の1ゲート先で隙間 約20px）
 */
export const DEFAULT_GATE_WIDTH = 0.84;
export const GATE_WIDTH_PARAM: NumParam = { kind: 'num', path: 'gateWidth', label: '扉の幅（レーン幅に対する割合。残りが左右の扉の隙間。描画だけ）', min: 0.5, max: 1, step: 0.02 };
export const normalizeGateWidth = num(GATE_WIDTH_PARAM, DEFAULT_GATE_WIDTH);

/**
 * 選択肢の文字の倍率（以前の大きさに対して）。1.4（Claude の判断・仮値）：扉の面に白い文字で大きく書く（参考画像の「A」「B」のように）。
 * 板の幅に収まらない長い選択肢は、まず少し横に詰め、それでも入らなければ文字を小さくする（最低文字サイズまで）
 */
export const DEFAULT_CHOICE_SIZE = 1.4;
export const CHOICE_SIZE_PARAM: NumParam = { kind: 'num', path: 'choiceSize', label: '選択肢の文字の大きさ（以前の何倍か。描画だけ）', min: 0.8, max: 1.6, step: 0.05, unit: '倍' };
export const normalizeChoiceSize = num(CHOICE_SIZE_PARAM, DEFAULT_CHOICE_SIZE);

/**
 * ゲートの形：
 * - frame＝細い柱2本と上の梁（問題の看板）でできた軽いゲートの枠に、扉2枚（初期。2026-11-30 ユーザー「間を白い壁というより、全体薄いゲートみたいな？」）。
 *   扉のまわり・扉のあいだは壁で埋めず向こうが見える（壁の不透明さ gateWallAlpha を上げると白い壁が入る。1 で以前の白い壁）
 * - doors＝扉2枚だけ（柱なし。看板は扉2枚の上に渡した横木）
 * 以前の 'wall' は frame として読む。扉の高さ 0（低い扉）のときは枠は付けない
 */
export type GateFrame = 'frame' | 'doors';
export const DEFAULT_GATE_FRAME: GateFrame = 'frame';
export const GATE_FRAME_PARAM: EnumParam = {
  kind: 'enum',
  path: 'gateFrame',
  label: 'ゲートの形（描画だけ）',
  options: [
    { value: 'frame', label: '細い枠＋扉2枚' },
    { value: 'doors', label: '扉2枚だけ' },
  ],
};
export const normalizeGateFrame = (v: unknown): GateFrame => (v === 'doors' ? 'doors' : v === 'frame' || v === 'wall' ? 'frame' : DEFAULT_GATE_FRAME);

/** 枠の中の壁の不透明さ（0＝壁なしで向こうが見える〜1＝白い壁）。初期 0（ユーザー「全体薄いゲート」） */
export const DEFAULT_GATE_WALL_ALPHA = 0;
export const GATE_WALL_ALPHA_PARAM: NumParam = { kind: 'num', path: 'gateWallAlpha', label: '枠の中の壁の不透明さ（0＝壁なし〜1＝白い壁。描画だけ）', min: 0, max: 1, step: 0.05 };
export const normalizeGateWallAlpha = num(GATE_WALL_ALPHA_PARAM, DEFAULT_GATE_WALL_ALPHA);

/** 枠の柱の太さ（道の半幅に対する割合）。初期 0.035（細い枠） */
export const DEFAULT_GATE_POST = 0.035;
export const GATE_POST_PARAM: NumParam = { kind: 'num', path: 'gatePost', label: '枠の柱の太さ（道の半幅に対する割合。0＝柱なし。描画だけ）', min: 0, max: 0.2, step: 0.005 };
export const normalizeGatePost = num(GATE_POST_PARAM, DEFAULT_GATE_POST);

/** 扉の不透明さ（扉の面。文字は常にはっきり）。初期 1 */
export const DEFAULT_GATE_DOOR_ALPHA = 1;
export const GATE_DOOR_ALPHA_PARAM: NumParam = { kind: 'num', path: 'gateDoorAlpha', label: '扉の不透明さ（扉の面だけ。文字はそのまま。描画だけ）', min: 0.3, max: 1, step: 0.05 };
export const normalizeGateDoorAlpha = num(GATE_DOOR_ALPHA_PARAM, DEFAULT_GATE_DOOR_ALPHA);

/** 窓の大きさ：扉の上の部分（扉の上端から看板の上まで）のうち、透ける割合。0＝窓なし（奥は文字だけ見える） */
export const DEFAULT_GATE_WINDOW = 1;
export const GATE_WINDOW_PARAM: NumParam = { kind: 'num', path: 'gateWindow', label: '窓の大きさ（扉の上の部分のうち透ける割合。0＝窓なし。描画だけ）', min: 0, max: 1, step: 0.05 };
export const normalizeGateWindow = num(GATE_WINDOW_PARAM, DEFAULT_GATE_WINDOW);

/**
 * 選択肢（回答）の位置：top＝扉の上部（問題の看板のすぐ下。窓は扉の下部）、bottom＝扉の下部（窓は上部。以前の形）。
 * 2026-11-30 ユーザー「回答は、問題の下、扉の上のほうがいいかも？」→ 初期 top（問題と回答が上下に近く、目線の移動が少ない）
 */
export type ChoicePos = 'top' | 'bottom';
export const DEFAULT_CHOICE_POS: ChoicePos = 'top';
export const CHOICE_POS_PARAM: EnumParam = {
  kind: 'enum',
  path: 'choicePos',
  label: '選択肢（回答）の位置（描画だけ）',
  options: [
    { value: 'top', label: '扉の上部（問題のすぐ下）' },
    { value: 'bottom', label: '扉の下部（以前の形）' },
  ],
};
export const normalizeChoicePos = (v: unknown): ChoicePos => (v === 'top' || v === 'bottom' ? v : DEFAULT_CHOICE_POS);

/**
 * 選択肢が上のときのゲートの高さ（縦の範囲に対する割合）。選択肢が上だと、次のゲートの看板と選択肢は
 * どちらも手前のゲートの上に出ていないと読めないので、ゲートを低くする必要がある。
 * 0.40（Claude の判断・仮値）：次のゲートの看板・選択肢が、どの画面でも隠れずに見える上限（0.42 前後）より少し下。
 * 選択肢が下のときは gateTall（0.74）を使う
 */
export const DEFAULT_GATE_TALL_TOP = 0.4;
export const GATE_TALL_TOP_PARAM: NumParam = { kind: 'num', path: 'gateTallTop', label: '選択肢が上のときのゲートの高さ（縦の範囲に対する割合。描画だけ）', min: 0.2, max: 0.95, step: 0.01 };
export const normalizeGateTallTop = num(GATE_TALL_TOP_PARAM, DEFAULT_GATE_TALL_TOP);

// ---- 時間の間隔（テンポ） ----

export type IntervalId = 'now' | 'wide' | 'ramp';

/**
 * 時間の間隔の仮値（50ms 単位に丸める。レベル上昇の間隔は変えない。短時間・長時間にも同じ比で効く）
 * - 広め：最初の間隔 ×1.25・最短の間隔 ×1.2。標準 2000→500ms が 2500→600ms（最後まで全体がゆっくり）
 * - 最初広め・加速強め：最初の間隔 ×1.25・最短は今のまま・速度の増分 speedMultStep 0.2→0.3。
 *   標準は 2500/(1+0.3n) で、速度上昇5回（Lv10）で今と同じ 1000ms、それ以降は今より速い（2026-11-30 ユーザーの感想「最初はゆったり、速くなるにつれて考える時間が短く」）
 */
export const INTERVAL_OPTIONS: readonly { id: IntervalId; label: string; initialScale: number; minScale: number; speedMultStep?: number }[] = [
  { id: 'now', label: '今', initialScale: 1, minScale: 1 },
  { id: 'wide', label: '広め', initialScale: 1.25, minScale: 1.2 },
  { id: 'ramp', label: '最初広め・加速強め', initialScale: 1.25, minScale: 1, speedMultStep: 0.3 },
];

export const INTERVAL_IDS: readonly IntervalId[] = INTERVAL_OPTIONS.map((o) => o.id);

/** 初期値は「最初広め・加速強め」（2026-11-30 ユーザーが試遊して決定）。「今」「広め」は比較用に残す */
export const DEFAULT_INTERVAL: IntervalId = 'ramp';

export function intervalOption(id: IntervalId) {
  return INTERVAL_OPTIONS.find((o) => o.id === id) ?? INTERVAL_OPTIONS[0];
}

const round50 = (v: number) => Math.round(v / 50) * 50;

/** 時間の間隔を設定に上書きした写しを返す。「今」なら同じオブジェクト（出題・設定ハッシュは従来どおり） */
export function applyInterval(id: IntervalId, cfg: GameConfig): GameConfig {
  const o = intervalOption(id);
  if (o.id === 'now') return cfg;
  const c = cloneConfig(cfg);
  c.tempo = {
    ...c.tempo,
    initialIntervalMs: round50(cfg.tempo.initialIntervalMs * o.initialScale),
    minIntervalMs: round50(cfg.tempo.minIntervalMs * o.minScale),
  };
  if (o.speedMultStep !== undefined) c.speedMultStep = o.speedMultStep;
  return c;
}
