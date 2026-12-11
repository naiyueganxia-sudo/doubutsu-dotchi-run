import { Rng, streamSeed } from '../core/rng.ts';
import type { OnlineConfig } from './config.ts';

/**
 * ランクマッチの待ち中に、ゴースト・CPU が1人ずつ席に入ってくる演出の予定（docs/online-design.md 17章。ユーザーの要望 2026-12-08・2026-12-09）。
 * サーバー（RoomCore）と、つながらないときの端末だけの待ち行列（src/app/rankMatch.ts の LocalMatchQueue）で同じものを使えるよう、
 * DOM・通信に依存しない計算だけを置く。値はすべて仮（config.ts の rankedBot*）。同じシードなら同じ予定になる。
 *
 * 考え方：
 * - 進み具合 p = (今 − 最初の人が来た時刻 − rankedBotFirstMs) ÷ (締め切り − rankedBotEndMs − 最初の人が来た時刻 − rankedBotFirstMs)（0..1）。
 *   締め切りが延びると p は戻らず、進みが遅くなるだけ（入った bot は抜けない）
 * - k 人目の bot（0始まり）は「しきい値[k] ≤ p^rankedBotCurve」になったら入ってよい。rankedBotCurve が1より小さいと、はじめのほうで多く入る
 * - しきい値の作り方（rankedBotTiming）：
 *   'random'（既定）= 1人目は p=0 すぐ（最初の人から約 rankedBotFirstMs）。残りは、あいだの長さをガンマ分布（形 rankedBotClump）で引いて
 *     全体を 0..1 に縮めたもの（既定の形 0.4）。rankedBotClump が小さいほど、続けて入ったり・しばらく誰も来なかったりする（1 でポアソン到着と同じばらつき）
 *   rankedBotLastFixed（既定 true。2026-12-09 ユーザー「最後の一人は同じタイミングでいい」）なら、8席目を埋める最後の1人は p=1（締め切りの
 *     rankedBotEndMs 前）に固定し、ばらつかせるのはそれより前の人だけ（最後の1人を追い越さない。最後の人の前にも少し間が残る）
 *   'even' = 前の作り。(k＋0.5)/(人数−1) を rankedBotJitter だけずらす（ほぼ一定の間隔に見える。比べる用）
 * - 席の数の目標 = 人の数の最大 ＋ 「しきい値を越えた bot の数」（上限は席の数）。人が空いている席に入っても bot は抜けず、
 *   予定は続く。最後の1人を固定するときは、人が来て bot の数が減っても、8席目（最後の1席）は p=1 まで埋めない。席が全部埋まっているときだけ、人と bot が入れ替わる（2026-12-09 ユーザー「枠が開いてる場合は増える形でうめる 8人埋まってた時に入れ替える」）
 * - 続けて入るときは rankedBotGapMs 以上あける。全部埋まってもすぐには始めない（始まる時刻は待ち時間のルールのまま）
 */

export type BotFillParams = Pick<OnlineConfig, 'rankedBotJoin' | 'rankedBotFirstMs' | 'rankedBotEndMs' | 'rankedBotJitter' | 'rankedBotCurve'>;
/** しきい値の作り方の値。数だけを渡すと前の作り（'even'、その数が rankedBotJitter） */
export type BotTimingParams = Pick<OnlineConfig, 'rankedBotTiming' | 'rankedBotClump' | 'rankedBotJitter'> & Partial<Pick<OnlineConfig, 'rankedBotLastFixed'>>;
/** 席の目標の計算に要る値（rankedBotTiming・rankedBotLastFixed は省いてよい。省くと最後の1席の固定はしない） */
export type BotTargetParams = BotFillParams & Partial<Pick<OnlineConfig, 'rankedBotTiming' | 'rankedBotLastFixed'>>;

/** 'random' で最後の1人を p=1 に固定するか（rankedBotLastFixed を省いたら既定の true） */
function lastFixed(t: Partial<Pick<OnlineConfig, 'rankedBotTiming' | 'rankedBotLastFixed'>>): boolean {
  return t.rankedBotTiming === 'random' && t.rankedBotLastFixed !== false;
}

/** 1人目の bot のしきい値（'random'）。0 にすると、進み具合 0（まだ始まっていない）でも入ってしまうので、ごく小さい正の数 */
const FIRST = 1e-6;

/** k 人目の bot（0始まり）が入る進み具合のしきい値（小さい順。n = 人数 − 1） */
export function botThresholds(n: number, seed: number, timing: number | BotTimingParams): number[] {
  if (n <= 0) return [];
  const r = new Rng(streamSeed(seed >>> 0, 'online.botFill'));
  const t: BotTimingParams = typeof timing === 'number' ? { rankedBotTiming: 'even', rankedBotClump: 1, rankedBotJitter: timing } : timing;
  if (t.rankedBotTiming === 'random') {
    // ばらつかせる人数 m（最後の1人を固定するなら、その人を除く）。あいだ m 個（1人目→2人目、…、m 人目→終わり）。
    // m 人目のあとにも少し間が残る（固定した最後の1人と重なりにくい）
    const fixed = lastFixed(t) && n >= 2;
    const m = fixed ? n - 1 : n;
    const shape = Math.max(0.05, Math.min(10, t.rankedBotClump));
    const gaps: number[] = [];
    for (let k = 0; k < m; k++) gaps.push(gammaSample(r, shape));
    const total = gaps.reduce((a, b) => a + b, 0);
    const xs = [FIRST];
    let s = 0;
    for (let k = 0; k < m - 1; k++) {
      s += gaps[k]!;
      xs.push(total > 0 ? Math.max(FIRST, Math.min(1, s / total)) : (k + 1) / m);
    }
    if (fixed) xs.push(1);
    return xs;
  }
  const j = Math.max(0, Math.min(1, t.rankedBotJitter));
  const xs: number[] = [];
  for (let k = 0; k < n; k++) xs.push(Math.max(0, Math.min(1, (k + 0.5 + j * (r.next() - 0.5)) / n)));
  return xs.sort((a, b) => a - b);
}

/** 待ちの進み具合（0..1）。since = 最初の人が来た時刻、deadline = いまの締め切り */
export function botProgress(now: number, since: number, deadline: number, p: BotFillParams): number {
  const a = since + p.rankedBotFirstMs;
  const b = deadline - p.rankedBotEndMs;
  if (now < a) return 0;
  if (b <= a) return 1;
  return Math.max(0, Math.min(1, (now - a) / (b - a)));
}

/**
 * 席に入っていてよい数（人＋bot）＝ humans ＋ しきい値を越えた bot の数。上限（席の数）は呼ぶ側で切る。
 * humans はこの待ちで同時にいた人の数の最大（人が抜けても目標は下げず、空いた席を bot で埋め直す。端末だけなら 1）。
 * rankedBotJoin が 'atEnd' なら bot は待ち中に入らない（0）
 */
export function botSeatTarget(thresholds: readonly number[], progress: number, p: BotTargetParams, humans = 1): number {
  if (p.rankedBotJoin !== 'gradual') return 0;
  const q = Math.pow(Math.max(0, Math.min(1, progress)), Math.max(0.05, p.rankedBotCurve));
  const n = Math.max(1, humans) + thresholds.filter((x) => x <= q).length;
  // 最後の1人を固定するとき：人が来て bot が少なくて済む場合も、最後の1席（席の数 = しきい値の数＋1）は p=1 まで埋めない。
  // 人だけで埋まるのは止めない（人の数そのものは下げない）
  if (lastFixed(p) && q < 1) return Math.min(n, Math.max(humans, thresholds.length));
  return n;
}

/** ガンマ分布（形 shape、尺度 1）。Marsaglia–Tsang。shape < 1 は shape＋1 から引いて U^(1/shape) をかける */
function gammaSample(r: Rng, shape: number): number {
  if (shape < 1) return gammaSample(r, shape + 1) * Math.pow(Math.max(1e-12, r.next()), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number;
    let v: number;
    do {
      x = normalSample(r);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = r.next();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(Math.max(1e-12, u)) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

function normalSample(r: Rng): number {
  const u = Math.max(1e-12, r.next());
  const v = r.next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
