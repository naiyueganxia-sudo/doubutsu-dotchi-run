import type { Lane } from '../src/core/config.ts';
import type { Game } from '../src/core/game.ts';
import { Rng, mix, streamSeed } from '../src/core/rng.ts';

/**
 * プレイヤーモデル（すべて仮定。実際の人間の楽しさ・上手さを表すものではない）。
 *
 * 1問ごとの流れ：
 * - ゲート i は前進位置が i − 視界ゲート数 に来たとき見え始める
 * - 問題は1問ずつ順に読む：読み始め = max(見え始め, 前の問題を読み終えた時刻)
 * - 読む時間は対数正規分布（中央値 + 難易度ごとの加算、ばらつき sigma）
 * - 正答率 = 基本正答率 − 問題難易度の低下 × (qDiff−1) − 選択肢難易度の低下 × (cDiff−1)。外れたら反対レーンを選ぶ
 * - 入力時刻 = max(読み終え, 前のゲート通過 + 反応時間)。前のゲートを通るまでは動かない（安全側の動き）
 * - 入力がゲート通過時刻に間に合わなければ、その問題は諦めて（入力しない）次の問題へ。
 *   pressLate のモデルは諦めずに押す（通過の後に入るので、そのゲートは間に合わず、次のゲートの窓に入る。Phase 5 の移動遅延ミスを出すため）
 *
 * 乱数はゲートごとに (シード, モデル, ゲート番号) から作る。判定方式やテンポを変えても、
 * 同じゲート番号での「知っているか・読む速さ・反応」は同じ値になる（共通乱数で比較の誤差を減らす）。
 */
export interface PlayerModel {
  id: string;
  label: string;
  baseAcc: number;
  accDropQ: number;
  accDropC: number;
  readMedianMs: number;
  readPerDiffMs: number;
  readSigma: number;
  motorMeanMs: number;
  motorSdMs: number;
  /** 間に合わなくても押す（省略 = 諦める。今までのモデルはすべて省略） */
  pressLate?: boolean;
  /** 何ゲート先から読み始めるか（省略 = 視界のゲート数＝見えたらすぐ読む。1 = 前のゲートを通ってから次を読む） */
  lookAhead?: number;
  /**
   * 難易度ごとの正答率の表（添字 x = (qDiff−1)+(cDiff−1)）。あれば直線（baseAcc − 低下×…）の代わりに使う。
   * 表にない x は直線の値。試遊に合わせたモデル（sim/fit.ts）だけが使う
   */
  accByDiff?: readonly number[];
  /** 正答率に足す値（合わせ込み用。省略 = 0） */
  accShift?: number;
}

export const PLAYERS: readonly PlayerModel[] = [
  { id: 'casual', label: 'ゆっくり', baseAcc: 0.88, accDropQ: 0.06, accDropC: 0.05, readMedianMs: 950, readPerDiffMs: 120, readSigma: 0.35, motorMeanMs: 230, motorSdMs: 50 },
  { id: 'average', label: 'ふつう', baseAcc: 0.93, accDropQ: 0.05, accDropC: 0.04, readMedianMs: 700, readPerDiffMs: 90, readSigma: 0.3, motorMeanMs: 180, motorSdMs: 40 },
  { id: 'skilled', label: '上級', baseAcc: 0.97, accDropQ: 0.03, accDropC: 0.03, readMedianMs: 480, readPerDiffMs: 60, readSigma: 0.25, motorMeanMs: 140, motorSdMs: 30 },
  // 速度の限界を見るための確認用（知識ミスがほぼない。現実のプレイヤー像ではない）
  { id: 'reflex', label: '高正答(確認用)', baseAcc: 0.997, accDropQ: 0.001, accDropC: 0.001, readMedianMs: 420, readPerDiffMs: 40, readSigma: 0.25, motorMeanMs: 130, motorSdMs: 30 },
];

function normal(r: Rng): number {
  // Box-Muller（1回で2つ消費。log(0) を避ける）
  const u1 = 1 - r.next();
  const u2 = r.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** 1ゲートぶんのプレイヤーの振る舞い（乱数の消費順は常に同じ） */
interface GateDraw {
  readMs: number;
  knows: boolean;
  motorMs: number;
}

function draw(p: PlayerModel, seed: number, i: number, qDiff: number, cDiff: number): GateDraw {
  const r = new Rng(mix(streamSeed(seed, `player:${p.id}`), i));
  const zRead = normal(r);
  const uKnow = r.next();
  const zMotor = normal(r);
  const med = p.readMedianMs + p.readPerDiffMs * (qDiff - 1 + (cDiff - 1));
  const x = qDiff - 1 + (cDiff - 1);
  const lin = p.baseAcc - p.accDropQ * (qDiff - 1) - p.accDropC * (cDiff - 1);
  const acc = Math.max(0, Math.min(1, (p.accByDiff?.[x] ?? lin) + (p.accShift ?? 0)));
  return {
    readMs: med * Math.exp(p.readSigma * zRead),
    knows: uKnow < acc,
    motorMs: Math.max(30, p.motorMeanMs + p.motorSdMs * zMotor),
  };
}

export interface PlayResult {
  /** 間に合わずに諦めた問題の数 */
  tooLate: number;
  hitLimit: boolean;
}

/** モデルでゲームを終了（または上限時間）まで進める */
export function playOut(g: Game, p: PlayerModel, seed: number, limitMs: number): PlayResult {
  const ahead = Math.min(g.cfg.view.gatesAhead, p.lookAhead ?? Infinity);
  let readFree = 0;
  let tooLate = 0;
  for (let i = 0; !g.isOver(); i++) {
    const T = g.gateTime(i);
    if (T > limitMs) {
      g.advanceTo(limitMs);
      return { tooLate, hitLimit: !g.isOver() };
    }
    const prevT = i === 0 ? 0 : g.gateTime(i - 1);
    const visible = i - ahead <= 0 ? 0 : g.gateTime(i - ahead);
    const gate = g.gate(i);
    const d = draw(p, seed, i, gate.meta.qDiff, gate.meta.cDiff);
    const decided = Math.max(visible, readFree) + d.readMs;
    const lane: Lane = d.knows ? gate.answerLane : ((1 - gate.answerLane) as Lane);
    const tIn = Math.floor(Math.max(decided, prevT + d.motorMs));
    let late = false;
    if (tIn < T) g.input(lane, tIn);
    else if (lane !== g.mover.target) {
      tooLate += 1;
      late = p.pressLate === true;
    }
    readFree = Math.min(decided, T);
    g.advanceTo(T);
    // 押し遅れ：通過の後に入れる（次のゲートの通過より前のときだけ。次のゲートの入力はこの後に計画される）
    if (late && !g.isOver() && tIn < g.gateTime(i + 1)) g.input(lane, tIn);
  }
  return { tooLate, hitLimit: false };
}
