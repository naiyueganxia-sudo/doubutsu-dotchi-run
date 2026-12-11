import type { HistoryWeight } from './config.ts';

/**
 * 再出題の履歴（指示書 5.2）。最後に出たゲート番号だけを覚え、直近ほど重みを下げる。
 * 重みは minFactor 未満にならない（0 にしない＝禁止しない）。
 */
export class History {
  private readonly last = new Map<string, number>();

  record(key: string, index: number): void {
    this.last.set(key, index);
  }

  lastSeen(key: string): number | undefined {
    return this.last.get(key);
  }

  /** ゲート index で key を選ぶときの重みの倍率（0 < 倍率 ≤ 1） */
  factor(key: string, index: number, w: HistoryWeight): number {
    return historyFactor(this.last.get(key), index, w);
  }
}

/**
 * 直前（age=1）で minFactor、age が window 以上で 1。その間は直線。
 */
export function historyFactor(lastIndex: number | undefined, index: number, w: HistoryWeight): number {
  const floor = Math.min(1, Math.max(1e-6, w.minFactor));
  if (lastIndex === undefined || w.window <= 0) return 1;
  const age = index - lastIndex;
  if (age >= w.window) return 1;
  if (age <= 1) return floor;
  return floor + ((1 - floor) * (age - 1)) / Math.max(1, w.window - 1);
}

/** 組み合わせのキー。左右の配置にも、どちらが正解かにも依存しない */
export function pairKey(rule: string, a: string, b: string): string {
  return a < b ? `${rule}:${a}|${b}` : `${rule}:${b}|${a}`;
}
