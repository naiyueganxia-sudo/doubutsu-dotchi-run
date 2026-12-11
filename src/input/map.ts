import type { Lane } from '../core/config.ts';

/**
 * 端末入力 → 共通命令 {lane, t} の変換規則（DOM 非依存・テスト用に分離）。
 */
export interface LaneCommand {
  lane: Lane;
  /** イベントの実時刻（performance.now() 基準、ms） */
  realT: number;
  source: 'key' | 'tap' | 'button' | 'swipe';
}

/** レーン入力のキー（物理キーの位置 event.code）。PC：矢印キーと A/D */
export const LANE_KEYS: Readonly<Record<string, Lane>> = { ArrowLeft: 0, KeyA: 0, ArrowRight: 1, KeyD: 1 };

/** キー入力をレーンにする。キーリピート・修飾キーつきは null */
export function keyToLane(code: string, repeat: boolean, modified: boolean): Lane | null {
  if (repeat || modified) return null;
  const l = LANE_KEYS[code];
  return l === undefined ? null : l;
}

/** 画面左右タップ：左半分なら左、右半分なら右 */
export function tapLane(x: number, width: number): Lane {
  return x < width / 2 ? 0 : 1;
}

/**
 * スワイプの判定。指の位置が始点から横に minPx 以上動き、横の動きが縦より大きければレーン。
 * 1回のなぞりで反対向きにも出せるよう、判定後は呼び出し側が始点を今の位置に置き直す。
 */
export function swipeLane(dx: number, dy: number, minPx: number): Lane | null {
  if (Math.abs(dx) < minPx) return null;
  if (Math.abs(dx) <= Math.abs(dy) * 1.2) return null;
  return dx < 0 ? 0 : 1;
}
