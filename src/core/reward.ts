import type { GameConfig } from './config.ts';

/** n 回獲得済みのときの次回必要正解数 = 初期値 + 基本増加幅 × n(n+1)/2 */
export function requiredFor(n: number, cfg: GameConfig['reward']): number {
  return cfg.initialRequired + (cfg.step * n * (n + 1)) / 2;
}

export type RewardKind = 'recover' | 'bonus';

export interface RewardResult {
  kind: RewardKind;
  /** ボーナスの点（回復なら0） */
  bonus: number;
  /** 何回目の獲得か（1始まり） */
  nth: number;
}

/**
 * 報酬ゲージ（指示書 第4章、確定ルール）。
 * - 累積正解数と、その区間の通常正解スコア合計を持つ。不正解でも両方維持
 * - 必要数に達したら1回獲得：バリアに空きがあれば1枚回復、満タンなら区間合計×換算率をボーナス
 * - ボーナス自体はゲージへ再加算しない
 * - 獲得後のみゲージをリセットし、次の必要数に更新
 */
export class RewardGauge {
  count = 0;
  sum = 0;
  got = 0;
  recovered = 0;
  bonusTimes = 0;
  bonusTotal = 0;
  private readonly cfg: GameConfig['reward'];

  constructor(cfg: GameConfig['reward']) {
    this.cfg = cfg;
  }

  get required(): number {
    return requiredFor(this.got, this.cfg);
  }

  /**
   * 正解1回分を加える。報酬を獲得したら結果を返す。
   * barrierFull：判定時点でバリアが満タンか
   */
  addCorrect(points: number, barrierFull: boolean): RewardResult | null {
    this.count += 1;
    this.sum += points;
    if (this.count < this.required) return null;
    let res: RewardResult;
    if (barrierFull) {
      const rate100 = Math.round(this.cfg.bonusRate * 100);
      const bonus = Math.floor((this.sum * rate100) / 100);
      this.bonusTimes += 1;
      this.bonusTotal += bonus;
      res = { kind: 'bonus', bonus, nth: this.got + 1 };
    } else {
      this.recovered += 1;
      res = { kind: 'recover', bonus: 0, nth: this.got + 1 };
    }
    this.got += 1;
    this.count = 0;
    this.sum = 0;
    return res;
  }
}
