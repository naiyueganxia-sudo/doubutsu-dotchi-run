import type { GameConfig, LevelUpKind } from './config.ts';

/** あるレベルでの状態（何回上がったか、通過間隔、難易度レベル） */
export interface LevelState {
  level: number;
  speedUps: number;
  /** 問題自体の難易度レベル */
  q: number;
  /** 選択肢の難易度レベル */
  c: number;
  intervalMs: number;
  /** このレベルに上がったときに上がった種類（レベル0と、上限で何も上がらなかったときは null） */
  raised: LevelUpKind | null;
}

/**
 * 難易度とテンポ（指示書 第3章）。
 * - レベルは「全体の通過ゲート数」で決まる：ゲート i（0始まり）はレベル floor(i / levelStepGates)
 * - レベル上昇のたびに levelUpPattern の順に1種類だけ上げる
 * - 速度・問題系には上限があり、上限後もゲームは続く
 * - ゲートの物理間隔は一定。速さ＝間隔÷通過間隔で、最短通過間隔が速度の上限
 * プレイヤーの正誤・報酬に一切依存しないので、対戦でも全員で同じになる。
 */
export class Tempo {
  private readonly cfg: GameConfig;
  private readonly states: LevelState[] = [];

  constructor(cfg: GameConfig) {
    this.cfg = cfg;
    this.states.push({
      level: 0,
      speedUps: 0,
      q: cfg.questionLevelStart,
      c: cfg.choiceLevelStart,
      intervalMs: this.intervalFor(0),
      raised: null,
    });
  }

  /**
   * 速度上昇 n 回後の通過間隔（整数ミリ秒）。
   * 増分は 0.01 単位に丸めて整数で計算する（浮動小数だと 1500÷4.8=312.5 のような x.5 の丸めが誤差で変わるため）。
   */
  intervalFor(speedUps: number): number {
    const t = this.cfg.tempo;
    const den = 100 + this.step100() * speedUps;
    return Math.max(t.minIntervalMs, Math.round((t.initialIntervalMs * 100) / den));
  }

  /** 速度倍率の増分（100倍の整数） */
  private step100(): number {
    return Math.round(this.cfg.speedMultStep * 100);
  }

  levelOfGate(i: number): number {
    return Math.floor(i / Math.max(1, this.cfg.tempo.levelStepGates));
  }

  stateForGate(i: number): LevelState {
    return this.state(this.levelOfGate(i));
  }

  state(level: number): LevelState {
    while (this.states.length <= level) this.states.push(this.raise(this.states[this.states.length - 1]));
    return this.states[level];
  }

  private capped(s: LevelState, kind: LevelUpKind): boolean {
    switch (kind) {
      case 'speed':
        return s.intervalMs <= this.cfg.tempo.minIntervalMs || this.step100() <= 0;
      case 'question':
        return s.q >= this.cfg.questionLevelMax;
      case 'choice':
        return s.c >= this.cfg.choiceLevelMax;
    }
  }

  private raise(prev: LevelState): LevelState {
    const level = prev.level + 1;
    const pat = this.cfg.levelUpPattern;
    const next: LevelState = { ...prev, level, raised: null };
    if (pat.length === 0) return next;
    const idx = (level - 1) % pat.length;
    let kind: LevelUpKind | null = pat[idx];
    if (this.capped(prev, kind)) {
      kind = null;
      if (this.cfg.cappedStepPolicy === 'next') {
        for (let k = 1; k < pat.length; k++) {
          const cand = pat[(idx + k) % pat.length];
          if (!this.capped(prev, cand)) {
            kind = cand;
            break;
          }
        }
      }
    }
    if (kind === 'speed') {
      next.speedUps = prev.speedUps + 1;
      next.intervalMs = this.intervalFor(next.speedUps);
    } else if (kind === 'question') next.q = prev.q + 1;
    else if (kind === 'choice') next.c = prev.c + 1;
    next.raised = kind;
    return next;
  }

  /** 得点用の速度倍率（100倍した整数。端数処理を整数で行うため） */
  speedMult100(s: LevelState): number {
    if (this.cfg.score.speedMultMode === 'step') {
      return 100 + this.step100() * s.speedUps;
    }
    return Math.round((100 * this.cfg.tempo.initialIntervalMs) / s.intervalMs);
  }

  /** 速度が上限に達するレベル（到達しないなら null）。開発者画面の表示用 */
  speedCapLevel(limit = 2000): number | null {
    for (let L = 0; L <= limit; L++) if (this.state(L).intervalMs <= this.cfg.tempo.minIntervalMs) return L;
    return null;
  }
}
