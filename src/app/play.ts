import type { Lane } from '../core/config.ts';
import type { Game, GameEvent } from '../core/game.ts';
import { GameClock } from './clock.ts';

/** 一時停止の記録（統計用。再生には不要） */
export interface PauseRecord {
  /** 停止したゲーム時刻 */
  t: number;
  /** 止まっていた実時間（ms） */
  ms: number;
  reason: 'manual' | 'hidden' | 'blur';
}

/**
 * 1回のプレイの進行（DOM 非依存）。
 * - 入力はイベントの実時刻をゲーム時刻に換算してため、フレームの advanceTo より先に game.input へ渡す
 * - 一時停止中はゲーム時刻が止まり、入力は捨てる
 * - 1フレームで進むゲーム時刻には上限がある（GameClock）
 * 同じ入力時刻なら、フレームの刻み方によらず結果は同じ（Game の性質）。
 */
export class PlaySession {
  readonly game: Game;
  readonly clock: GameClock;
  readonly pauses: PauseRecord[] = [];
  /** 入力として押された回数（受け付けられなかったものも含む） */
  presses = 0;
  private queue: { lane: Lane; t: number }[] = [];
  private pausedAt: { real: number; rec: PauseRecord } | null = null;

  constructor(game: Game, maxFrameMs: number) {
    this.game = game;
    this.clock = new GameClock(maxFrameMs);
  }

  get running(): boolean {
    return this.clock.running && !this.game.isOver();
  }

  get paused(): boolean {
    return this.pausedAt !== null;
  }

  /** ゲーム時刻 0 から動かし始める */
  begin(realMs: number): void {
    this.clock.start(realMs, 0);
  }

  /** レーン入力。動いていなければ false（捨てる） */
  press(lane: Lane, realMs: number): boolean {
    if (!this.running) return false;
    this.presses += 1;
    this.queue.push({ lane, t: this.clock.timeAt(realMs) });
    return true;
  }

  /** フレームごとに呼ぶ。この間に起きたイベントを返す */
  frame(realMs: number): GameEvent[] {
    if (this.running) this.step(realMs);
    return this.game.drainEvents();
  }

  private step(realMs: number): void {
    const t = this.clock.tick(realMs);
    const q = this.queue;
    this.queue = [];
    for (const p of q) {
      if (this.game.isOver()) break;
      this.game.input(p.lane, Math.min(p.t, t));
    }
    this.game.advanceTo(t);
  }

  /** 一時停止。止める瞬間までの入力と判定は反映する */
  pause(realMs: number, reason: PauseRecord['reason']): void {
    if (this.pausedAt || !this.running) return;
    this.step(realMs);
    this.clock.pause();
    const rec: PauseRecord = { t: this.clock.now, ms: 0, reason };
    this.pauses.push(rec);
    this.pausedAt = { real: realMs, rec };
  }

  resume(realMs: number): void {
    if (!this.pausedAt) return;
    this.pausedAt.rec.ms = Math.max(0, Math.round(realMs - this.pausedAt.real));
    this.pausedAt = null;
    this.queue = [];
    if (!this.game.isOver()) this.clock.resume(realMs);
  }

  /** 終了（やめる）。時計を止める */
  stop(): void {
    this.clock.pause();
    this.queue = [];
  }
}
