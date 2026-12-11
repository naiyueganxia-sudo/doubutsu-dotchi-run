import type { Rng } from '../core/rng.ts';
import type { Switchable } from './config.ts';

/**
 * 切替ポリシーに従って、ゲート番号ごとの選択肢（ジャンル・表現・ルール）を決める。
 * 区間ごとに1回だけ抽選し、区間は番号順に決める（どの順で問い合わせても同じ結果）。
 * 乱数列は用途ごとに別のものを渡す。
 */
export class Selector<T> {
  private readonly sw: Switchable<T>;
  private readonly rng: Rng;
  private readonly segs: number[] = [];

  constructor(sw: Switchable<T>, rng: Rng) {
    if (sw.options.length === 0) throw new Error('切替の候補が空です');
    this.sw = sw;
    this.rng = rng;
  }

  segmentOf(i: number): number {
    const p = this.sw.policy;
    if (p.mode === 'fixed') return 0;
    if (p.mode === 'each') return i;
    return Math.floor(i / Math.max(1, Math.floor(p.every)));
  }

  indexAt(i: number): number {
    const p = this.sw.policy;
    const n = this.sw.options.length;
    if (p.mode === 'fixed' || n === 1) return 0;
    const seg = this.segmentOf(i);
    if (p.mode === 'segment' && p.order === 'sequential') return seg % n;
    while (this.segs.length <= seg) this.segs.push(this.draw(this.segs.length > 0 ? this.segs[this.segs.length - 1] : -1));
    return this.segs[seg];
  }

  at(i: number): T {
    return this.sw.options[this.indexAt(i)];
  }

  private draw(prev: number): number {
    const n = this.sw.options.length;
    const w = this.sw.options.map((_, k) => {
      const base = this.sw.weights?.[k] ?? 1;
      return this.sw.avoidRepeat && k === prev ? 0 : base;
    });
    const k = this.rng.weighted(w);
    if (k >= 0) return k;
    // 重みがすべて0（直前を除いたら残らない等）なら均等
    return this.rng.int(n);
  }
}
