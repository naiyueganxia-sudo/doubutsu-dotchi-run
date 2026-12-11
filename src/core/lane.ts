import type { JudgeMode, Lane } from './config.ts';

/**
 * 左右レーンの移動（指示書 2章）。
 *
 * 位置は整数（0 = 左レーンの中心, M = 右レーンの中心, M = 移動時間ms）で持ち、1ms で 1 進む。
 * 時刻も整数ミリ秒なので、計算に丸め誤差がなく、どの刻みで進めても同じ結果になる。
 *
 * - 入力は「レーン指定」。今の目標レーンと同じ入力は無視する（移動を再開始しない）
 * - 移動途中の逆方向入力は、その位置から折り返す
 * - 先行入力キューは持たない
 *
 * B方式の判定レーン（judged）はヒステリシスつき：
 *   今の判定レーンと反対側へ、移動量が閾値（thr = θ×M）に達した時点で切り替わる。
 *   θ=0.5 なら中央線、θ=1 なら移動完了で切り替わる。θ=0 ならC方式と同じ。
 *   入力と入力の間の動きは単調なので、入力時刻と判定時刻にだけ更新すれば正確。
 */
export class LaneMover {
  readonly M: number;
  readonly thr: number;
  target: Lane;
  private p0: number;
  private t0: number;
  private judged: Lane;

  constructor(initial: Lane, moveMs: number, thresholdB: number) {
    this.M = Math.max(1, Math.round(moveMs));
    const th = Math.min(1, Math.max(0, thresholdB));
    this.thr = Math.round(th * this.M);
    this.target = initial;
    this.p0 = initial === 1 ? this.M : 0;
    this.t0 = 0;
    this.judged = initial;
  }

  /** 時刻 t（整数ms）での位置 0..M */
  posAt(t: number): number {
    const dir = this.target === 1 ? 1 : -1;
    const p = this.p0 + dir * (t - this.t0);
    return p < 0 ? 0 : p > this.M ? this.M : p;
  }

  /** 描画用の横位置 0..1 */
  xAt(t: number): number {
    return this.posAt(t) / this.M;
  }

  isMoving(t: number): boolean {
    const p = this.posAt(t);
    return this.target === 1 ? p < this.M : p > 0;
  }

  private updateJudged(t: number): void {
    if (this.judged === this.target) return;
    const p = this.posAt(t);
    if (this.target === 1 ? p >= this.thr : p <= this.M - this.thr) this.judged = this.target;
  }

  /** レーン指定の入力。受け付けたら true（同じレーンへの入力は false） */
  input(lane: Lane, t: number): boolean {
    if (lane === this.target) return false;
    this.updateJudged(t);
    this.p0 = this.posAt(t);
    this.t0 = t;
    this.target = lane;
    return true;
  }

  /** ゲート通過時刻 t での判定レーン */
  judgeAt(t: number, mode: JudgeMode): Lane {
    if (mode === 'C') return this.target;
    this.updateJudged(t);
    return this.judged;
  }
}

/**
 * 受け付けた入力の列から、時刻 t（描画用に小数も可）の横位置 0..1 をたどり直す。
 * Game のレーンの動きは入力だけで決まる（LaneMover）ので、本人の画面と同じ位置になる。
 * inputs は時刻順（Game.inputs の形）。t より後の入力は使わない。
 * LaneMover.xAt は最後の入力より前の時刻を正しく返せないので、過去の時刻（観戦の遅延表示など）はこちらを使う。
 */
export function xFromInputs(cfg: { initialLane: Lane; moveMs: number; judge: { thresholdB: number } }, inputs: readonly { t: number; lane: Lane }[], t: number): number {
  const m = new LaneMover(cfg.initialLane, cfg.moveMs, cfg.judge.thresholdB);
  for (const p of inputs) {
    if (p.t > t) break;
    m.input(p.lane, p.t);
  }
  return m.xAt(t);
}
