import { LEFT, RIGHT, type Lane } from '../core/config.ts';
import type { Rng } from '../core/rng.ts';
import type { DirectionConfig, DirectionProfile } from './config.ts';

/**
 * 正解方向の抽選（指示書 5.2）。問題用とは別の乱数列（'course.direction'）を使うので、
 * ここの設定を変えても問題の並びは変わらない。
 * personality のときのプロファイル抽選も別の列（'course.personality'）。
 */
export class DirectionPicker {
  readonly profile: DirectionProfile;
  private readonly rng: Rng;
  private prev: Lane | null = null;

  constructor(cfg: DirectionConfig, rng: Rng, personalityRng: Rng) {
    this.rng = rng;
    if (cfg.mode === 'personality' && cfg.profiles.length > 0) {
      const k = personalityRng.weighted(cfg.profiles.map((p) => p.weight));
      this.profile = { ...cfg.profiles[k >= 0 ? k : 0] };
    } else {
      this.profile = { ...cfg.profile };
    }
  }

  /** 次のゲートの正解レーン（ゲート番号順に呼ぶ） */
  next(): Lane {
    const p = this.profile;
    let lane: Lane;
    if (p.mode === 'markov' && this.prev !== null) {
      const sw = this.rng.chance(p.switchRate);
      lane = sw ? (this.prev === LEFT ? RIGHT : LEFT) : this.prev;
    } else {
      lane = this.rng.chance(p.leftRatio) ? LEFT : RIGHT;
    }
    this.prev = lane;
    return lane;
  }
}
