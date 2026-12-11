import type { Lane } from '../src/core/config.ts';
import type { Game } from '../src/core/game.ts';
import { Rng, hashString, mix, streamSeed } from '../src/core/rng.ts';

/**
 * ゴーストの試験用の「人間らしい」合成プレイヤー（仮定。実際の人間の記録ではない）。
 * 本物のランキングの記録がまだ手元にないので、迷い・反応のばらつき・得意不得意を持つ記録をこれで作り、
 * ゴーストがその傾向をまねられるかを確かめる。
 *
 * - 正答率：基本 − 難易度の低下 ＋ ジャンルごとの得意・不得意（ジャンル名から決まる ±genreSpread）
 * - 決める時間：前のゲート（停止のあとは再開）からの対数正規。速いほど少し縮む
 * - 迷い：waver の割合で、一度動いてから戻す（最後に決めたレーンへ）
 * - 停止中に動くこともある（再開前に入力）
 * - 間に合わなければ入力しない
 */
export interface HumanLike {
  id: string;
  baseAcc: number;
  dropQ: number;
  dropC: number;
  genreSpread: number;
  latMedianMs: number;
  latSigma: number;
  /** 決める時間 × (間隔 ÷ 2000)^speedExp */
  speedExp: number;
  waver: number;
  /** 停止のあと、再開前に動く割合 */
  moveDuringStop: number;
}

export const HUMANLIKES: readonly HumanLike[] = [
  { id: 'h-careful', baseAcc: 0.93, dropQ: 0.05, dropC: 0.04, genreSpread: 0.08, latMedianMs: 700, latSigma: 0.45, speedExp: 0.6, waver: 0.12, moveDuringStop: 0.5 },
  { id: 'h-quick', baseAcc: 0.9, dropQ: 0.06, dropC: 0.05, genreSpread: 0.05, latMedianMs: 380, latSigma: 0.5, speedExp: 0.4, waver: 0.2, moveDuringStop: 0.8 },
];

function normal(r: Rng): number {
  const u1 = 1 - r.next();
  const u2 = r.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** 合成プレイヤーでソロを最後まで（または limitMs まで）遊ぶ */
export function playHumanLike(g: Game, h: HumanLike, seed: number, limitMs: number): void {
  const s0 = streamSeed(seed, `human:${h.id}`);
  while (!g.isOver()) {
    const i = g.nextGate;
    const T = g.gateTime(i);
    if (T > limitMs) {
      g.advanceTo(limitMs);
      return;
    }
    const r = new Rng(mix(s0, i));
    const gate = g.gate(i);
    const prev = i === 0 ? 0 : g.gateTime(i - 1);
    const last = g.stops[g.stops.length - 1];
    const afterStop = !!last && last.index === i - 1;
    const base = afterStop ? last.end : prev;
    const interval = g.tempo.stateForGate(i).intervalMs;
    const gdev = ((hashString(`${h.id}:${gate.meta.genre}`) % 1000) / 999 - 0.5) * 2 * h.genreSpread;
    const acc = Math.max(0.05, Math.min(0.99, h.baseAcc - h.dropQ * (gate.meta.qDiff - 1) - h.dropC * (gate.meta.cDiff - 1) + gdev));
    const ok = r.next() < acc;
    const final: Lane = ok ? gate.answerLane : ((1 - gate.answerLane) as Lane);
    let lat = h.latMedianMs * Math.exp(h.latSigma * normal(r)) * Math.pow(interval / 2000, h.speedExp);
    if (afterStop && r.next() < h.moveDuringStop) lat -= (last.end - last.start) * r.next();
    else r.next();
    const waver = r.next() < h.waver;
    const gap = 150 + 200 * r.next();
    const tFinal = Math.floor(base + lat);
    const plans: { t: number; lane: Lane }[] = [];
    const cur = g.mover.target;
    if (waver) {
      const t1 = Math.floor(Math.max(prev, base + lat * 0.45));
      plans.push({ t: t1, lane: (cur === final ? 1 - final : final) as Lane });
      if (cur !== final) plans.push({ t: Math.floor(t1 + gap), lane: (1 - final) as Lane });
      plans.push({ t: Math.max(tFinal, Math.floor(t1 + 2 * gap)), lane: final });
    } else if (cur !== final) plans.push({ t: tFinal, lane: final });
    for (const p of plans) if (p.t < T && p.t >= g.now) g.input(p.lane, p.t);
    g.advanceTo(T);
  }
}
