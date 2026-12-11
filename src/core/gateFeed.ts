import type { Game } from './game.ts';
import type { CourseSource, GateContent } from './types.ts';

/**
 * 届いたゲートだけを持つコース（Q-46 ⑤、online-design 16.1 案C。R-49 ユーザー決定 2026-12-11）。
 *
 * 対戦ではシードをブラウザに渡さず、サーバーが見える少し前のゲートだけを答えつきで配る。
 * ブラウザの Game はこの GateFeed をコースとして持ち、届いた分だけで進む（Game は has(i) を見て、届いていないゲートの手前で待つ）。
 * 同じ入力なら、ゲートが遅れて届いても結果は全部届いていたときと同じ（判定は本来の時刻で行う）。
 *
 * - push は番号順でなくてよい。同じ番号が2回来たら、中身が同じなら無視、違えば Error（届いたものは変えない：指示書 2章）
 * - 同じ GateFeed を何度でも使える（Game はコースを書き換えない）
 */
export class GateNotReadyError extends Error {
  readonly index: number;
  constructor(index: number) {
    super(`ゲート ${index} はまだ届いていない`);
    this.name = 'GateNotReadyError';
    this.index = index;
  }
}

export class GateFeed implements CourseSource {
  private readonly gates = new Map<number, GateContent>();
  private run = 0;

  push(g: GateContent): void {
    const i = g.index;
    if (!Number.isSafeInteger(i) || i < 0) throw new RangeError(`GateFeed: ゲート番号が不正: ${String(i)}`);
    const old = this.gates.get(i);
    if (old) {
      if (JSON.stringify(old) !== JSON.stringify(g)) throw new Error(`GateFeed: ゲート ${i} が違う中身で2回届いた`);
      return;
    }
    this.gates.set(i, g);
    while (this.gates.has(this.run)) this.run += 1;
  }

  has(i: number): boolean {
    return this.gates.has(i);
  }

  get(i: number): GateContent {
    const g = this.gates.get(i);
    if (!g) throw new GateNotReadyError(i);
    return g;
  }

  /** 0 から続けて届いている数 */
  get contiguous(): number {
    return this.run;
  }
}

/** has(i) を持つコース（届いた分だけで進むもの）か */
export function isStreamedCourse(c: CourseSource): c is CourseSource & { has(i: number): boolean } {
  return typeof (c as { has?: unknown }).has === 'function';
}

/**
 * 時刻 t までに、その Game の人に届けておくべき最後のゲート番号（サーバーが配る範囲）。
 * ＝ floor(positionAt(t)) ＋ 視界のゲート数（cfg.view.gatesAhead）＋ lead。lead は見え始めより何ゲート早く送るか（オンライン側の仮値 2〜3）。
 * 止まった回数は席ごとに違うので、席ごと（サーバーの Versus の中のその席の Game）で計算する。開始前は t＝0 で最初に送る分が出る。
 */
export function feedUntil(g: Pick<Game, 'positionAt' | 'cfg'>, t: number, lead: number): number {
  const pos = Math.max(0, Math.floor(g.positionAt(Math.max(0, t))));
  return pos + Math.max(0, Math.floor(g.cfg.view.gatesAhead)) + Math.max(0, Math.floor(lead));
}
