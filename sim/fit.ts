import type { PlayAnalysis } from '../src/core/playtest.ts';
import { Rng } from '../src/core/rng.ts';
import { PLAYERS, type PlayerModel } from './model.ts';

/**
 * 試遊の記録からプレイヤーモデル（sim/model.ts の形）を合わせる（Phase 5 順4）。
 * 1人分・十数回の記録を前提にした、簡単で説明しやすい当てはめ：
 *
 * - 正答率：ゲートごとの正誤を、実際の難易度 x =（qDiff−1）+（cDiff−1）に直線で当てる（最小二乗）。
 *   baseAcc = 切片、accDropQ = accDropC = 傾き（問題と選択肢の難易度は分けない。分けるにはデータが足りない）。
 *   遅れ・入力なし・迷いのミスも外れとして含める（モデルは外れ＝反対のレーンなので、結果の数は合う）。
 *   そのうえで難易度ごとの正答率の表（accByDiff）を作る：人の値を、件数の少ないところは直線に寄せ（TABLE_PRIOR_N 件ぶん）、
 *   難しいほど下がるように揃える。初めての試遊（2026-12-10）で、正答率が直線ではなく「難易度5までほぼ一定、6で下がる」形だったため
 * - 読み方：前のゲートの通過から最後の入力までの時間（決める時間。停止の直後を除く）の中央が readAheadMs 未満なら
 *   「見えたら先に読む」（lookAhead＝視界、反応＝決める時間の分布。読む時間は観測できないので ふつう の値のまま）、
 *   それ以上なら「1問ずつ読む」（lookAhead 1、読む時間の中央＝難易度ごとの決める時間の中央に当てた直線の切片、加算＝その傾き、σ＝対数の標準偏差）
 * - 押し遅れ：遅れのミス（通過直後の押し直し）が1件でもあれば pressLate
 *
 * 不確かさはプレイ単位のブートストラップ（同じ人の記録を引き直す）で出す。全体の正解率は、二項の区間（Wilson）と広い方を使う
 * （プレイが数回だとブートストラップの組み合わせが少なく、幅が狭く出すぎるため）。人のあいだのばらつきは出ない。
 */

export interface FitResult {
  model: PlayerModel;
  gates: number;
  plays: number;
  readsAhead: boolean;
  decideMedianMs: number;
  /** 人のゲート正解率（全体）と、難易度 x ごとの件数・正解数 */
  accuracy: number;
  byX: { x: number; n: number; correct: number }[];
  /** ブートストラップの 2.5% / 97.5%（baseAcc、傾き、全体の正解率、決める時間の中央） */
  ci: { baseAcc: [number, number]; drop: [number, number]; accuracy: [number, number]; decideMedianMs: [number, number] };
}

/** 難易度ごとの正答率の表を、件数が少ないところは直線に寄せる重み（仮値：この件数ぶんの直線の値を足す） */
export const TABLE_PRIOR_N = 10;
export const MAX_X = 8;

export const READ_AHEAD_MS = 350;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s[Math.floor(s.length / 2)];
};

function core(plays: readonly PlayAnalysis[]) {
  // 正答率の直線
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  const dec: number[] = [];
  const decByX = new Map<number, number[]>();
  const accX = new Map<number, { n: number; correct: number }>();
  for (const p of plays) {
    for (const g of p.perGate) {
      const x = g.actualDiff - 2;
      const y = g.correct ? 1 : 0;
      const ax = accX.get(x) ?? accX.set(x, { n: 0, correct: 0 }).get(x)!;
      ax.n += 1;
      ax.correct += y;
      n += 1;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      if (g.decideMs !== null && !g.afterStop && g.decideMs > 0) {
        dec.push(g.decideMs);
        (decByX.get(x) ?? decByX.set(x, []).get(x)!).push(g.decideMs);
      }
    }
  }
  const den = n * sxx - sx * sx;
  const slope = n > 0 && den > 0 ? (n * sxy - sx * sy) / den : 0;
  const base = n > 0 ? (sy - slope * sx) / n : NaN;
  // 決める時間の中央の、難易度ごとの傾き（件数の重みつき最小二乗）
  let w = 0;
  let wx = 0;
  let wy = 0;
  let wxx = 0;
  let wxy = 0;
  for (const [x, ds] of decByX) {
    if (ds.length < 5) continue;
    const m = median(ds);
    w += ds.length;
    wx += ds.length * x;
    wy += ds.length * m;
    wxx += ds.length * x * x;
    wxy += ds.length * x * m;
  }
  const dd = w * wxx - wx * wx;
  const perDiff = w > 0 && dd > 0 ? (w * wxy - wx * wy) / dd : 0;
  /** 難易度 x=0 での決める時間の中央（直線の切片）。当てられなければ全体の中央 */
  const decAt0 = w > 0 && dd > 0 ? (wy - perDiff * wx) / w : median(dec);
  const logs = dec.map((d) => Math.log(d));
  const mu = logs.reduce((a, b) => a + b, 0) / Math.max(1, logs.length);
  const sigma = Math.sqrt(logs.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, logs.length - 1));
  return { n, acc: n ? sy / n : NaN, accX, base, drop: -slope, dec, decMedian: median(dec), decAt0, perDiff, sigma };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 二項の 95% 区間（Wilson）。ゲートを独立と見たときの幅（プレイが少ないとブートストラップの幅は狭すぎるので、広い方を使う） */
export function wilson(k: number, n: number): [number, number] {
  if (n <= 0) return [NaN, NaN];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [c - h, c + h];
}
const widen = (a: [number, number], b: [number, number]): [number, number] => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

export function fitPlayer(plays: readonly PlayAnalysis[], gatesAhead: number, opts: { bootstrap?: number; seed?: number; id?: string; label?: string } = {}): FitResult {
  const c = core(plays);
  const avg = PLAYERS.find((p) => p.id === 'average')!;
  const readsAhead = c.decMedian < READ_AHEAD_MS;
  const drop = clamp(c.drop, 0, 0.3);
  const late = plays.some((p) => p.misses.late > 0);
  const model: PlayerModel = {
    id: opts.id ?? 'fitted',
    label: opts.label ?? '試遊に合わせたモデル',
    baseAcc: clamp(c.base, 0.5, 1),
    accDropQ: drop,
    accDropC: drop,
    readMedianMs: readsAhead ? avg.readMedianMs : Math.round(Math.max(100, c.decAt0)),
    readPerDiffMs: readsAhead ? avg.readPerDiffMs : Math.round(clamp(c.perDiff, 0, 500)),
    readSigma: readsAhead ? avg.readSigma : Number(clamp(c.sigma, 0.05, 1).toFixed(2)),
    motorMeanMs: readsAhead ? Math.round(clamp(c.decMedian, 60, READ_AHEAD_MS)) : avg.motorMeanMs,
    motorSdMs: avg.motorSdMs,
    lookAhead: readsAhead ? gatesAhead : 1,
    pressLate: late,
  };
  // 難易度ごとの表：件数の少ないところは直線に寄せ、難しいほど下がる（増えない）ようにする
  const lin = (x: number) => clamp(model.baseAcc - drop * x, 0, 1);
  const table: number[] = [];
  for (let x = 0; x <= MAX_X; x++) {
    const a = c.accX.get(x);
    const v = a ? (a.correct + TABLE_PRIOR_N * lin(x)) / (a.n + TABLE_PRIOR_N) : lin(x);
    table.push(Number(Math.min(v, x > 0 ? table[x - 1] : 1).toFixed(4)));
  }
  model.accByDiff = table;
  // プレイ単位のブートストラップ
  const B = opts.bootstrap ?? 200;
  const r = new Rng(opts.seed ?? 1);
  const bs: { base: number; drop: number; dec: number; acc: number }[] = [];
  for (let b = 0; b < B && plays.length > 0; b++) {
    const pick = Array.from({ length: plays.length }, () => plays[r.int(plays.length)]);
    const x = core(pick);
    bs.push({ base: x.base, drop: x.drop, dec: x.decMedian, acc: x.acc });
  }
  const ci = (f: (x: { base: number; drop: number; dec: number; acc: number }) => number): [number, number] => {
    const s = bs.map(f).filter(Number.isFinite).sort((a, b) => a - b);
    return s.length === 0 ? [NaN, NaN] : [s[Math.floor(0.025 * s.length)], s[Math.min(s.length - 1, Math.floor(0.975 * s.length))]];
  };
  return {
    model,
    gates: c.n,
    plays: plays.length,
    readsAhead,
    decideMedianMs: c.decMedian,
    accuracy: c.acc,
    byX: [...c.accX].sort((a, b) => a[0] - b[0]).map(([x, v]) => ({ x, n: v.n, correct: v.correct })),
    ci: { baseAcc: ci((x) => x.base), drop: ci((x) => x.drop), accuracy: widen(ci((x) => x.acc), wilson(c.acc * c.n, c.n)), decideMedianMs: ci((x) => x.dec) },
  };
}

/**
 * 正答率の合わせ込み：モデルを実際に遊ばせたときの正解率が target になるよう、正答率に足す値（accShift）を二分法で決める。
 * 当てはめの正答率には時間切れなどのミスも入っているので、そのまま使うとモデルの時間切れと二重に数える。そのずれを直す。
 * accuracyOf は同じシードの列で遊ばせて正解率を返す（共通乱数なので accShift に対して単調）。
 * 人とモデルでは通ったゲートの難しさの割合が違うので、accuracyOf は人の難易度の割合で重みをつけた正解率にするとよい（weightedAccuracy）。
 */
export function calibrateAcc(model: PlayerModel, target: number, accuracyOf: (m: PlayerModel) => number, iters = 12): { model: PlayerModel; accuracy: number } {
  let lo = -0.3;
  let hi = 0.3;
  let best = { model, accuracy: accuracyOf(model) };
  for (let k = 0; k < iters; k++) {
    const mid = (lo + hi) / 2;
    const m = { ...model, accShift: mid };
    const a = accuracyOf(m);
    if (Math.abs(a - target) < Math.abs(best.accuracy - target)) best = { model: m, accuracy: a };
    if (a < target) lo = mid;
    else hi = mid;
  }
  return { model: { ...best.model, accShift: Number((best.model.accShift ?? 0).toFixed(4)) }, accuracy: best.accuracy };
}

/** 難易度 x ごとの正解率を、重み（人の難易度の割合）でまとめる。モデルに無い x は全体の正解率で埋める */
export function weightedAccuracy(model: Map<number, { n: number; correct: number }>, weights: readonly { x: number; n: number }[]): number {
  let tn = 0;
  let tc = 0;
  for (const v of model.values()) {
    tn += v.n;
    tc += v.correct;
  }
  const overall = tn ? tc / tn : 0;
  const W = weights.reduce((a, w) => a + w.n, 0);
  let s = 0;
  for (const w of weights) {
    const m = model.get(w.x);
    s += w.n * (m && m.n > 0 ? m.correct / m.n : overall);
  }
  return W ? s / W : overall;
}
