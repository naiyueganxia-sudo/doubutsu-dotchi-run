/**
 * ゲーム時刻（整数ms）。一時停止中は進まない。1フレームで進む量に上限を設ける（T-08、Q-18）。
 * 実時間はすべて performance.now() と同じ基準（ms）。DOM に依存しないのでテストできる。
 */
export class GameClock {
  /** 経過したゲーム時刻（小数。描画の補間に使う） */
  timeF = 0;
  running = false;
  maxFrameMs: number;
  private lastReal = 0;

  constructor(maxFrameMs: number) {
    this.maxFrameMs = Math.max(1, maxFrameMs);
  }

  /** 判定に使う整数のゲーム時刻 */
  get now(): number {
    return Math.floor(this.timeF);
  }

  start(realMs: number, atMs = 0): void {
    this.timeF = atMs;
    this.lastReal = realMs;
    this.running = true;
  }

  pause(): void {
    this.running = false;
  }

  resume(realMs: number): void {
    this.lastReal = realMs;
    this.running = true;
  }

  /** フレームごとに呼ぶ。進めた後の整数ゲーム時刻を返す */
  tick(realMs: number): number {
    if (this.running) {
      const dt = realMs - this.lastReal;
      if (dt > 0) this.timeF += Math.min(dt, this.maxFrameMs);
      this.lastReal = Math.max(this.lastReal, realMs);
    }
    return this.now;
  }

  /**
   * 入力イベントの発生時刻（実時間）をゲーム時刻（整数ms）に換算する。
   * 直前のフレームからの経過を足すが、0〜1フレーム上限の範囲に収める。
   */
  timeAt(eventRealMs: number): number {
    if (!this.running) return this.now;
    const dt = Math.min(Math.max(eventRealMs - this.lastReal, 0), this.maxFrameMs);
    return Math.floor(this.timeF + dt);
  }
}

/** event.timeStamp が performance.now() と同じ基準でない環境への備え（第一弾と同じ） */
export function eventTime(e: Event): number {
  const now = performance.now();
  const ts = e.timeStamp;
  if (!ts || ts > now + 50 || ts < now - 1000) return now;
  return ts;
}
