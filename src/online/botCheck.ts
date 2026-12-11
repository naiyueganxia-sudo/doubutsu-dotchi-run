import type { Game } from '../core/game.ts';
import type { OnlineConfig } from './config.ts';

/**
 * 対戦のあとに「自動で走っている（bot）らしい走り」に印をつける（Q-53 ⑥・docs/online-design.md 16.2 ② 案B・18章。ユーザー決定 2026-12-11 R-49）。
 * 印をつけて数えるだけ。罰しない（席から外す・結果を消す、などはしない）。完全には見分けられない（人らしく作った bot は通る）。
 * 誤って人を疑わないよう、しきい値は合成の人（sim/humanlike.ts）と今ある本物の記録で、人がまず引っかからない側に置く（値はすべて仮。config.ts の botCheck*）。
 *
 * 見るもの（席ごと。サーバーが受け付けた入力でたどり直した Game の stats・stops）：
 * - 決める時間：ゲート i の判定に効いた最後の入力の時刻 − 前のゲートの通過時刻。前のゲートで入力がなかったゲート（そのまま通った）と、
 *   ミスの停止のすぐあとのゲート（停止中に動けるので測れない）、最初のゲートは数えない
 * - 'fast'：決める時間が botCheckFastMs 未満のゲートの割合が botCheckFastShare 以上（字を読んで選ぶには短すぎる）
 * - 'regular'：決める時間のばらつき（中央値からのずれの中央値 ÷ 中央値。間隔に合わせた比でも見る）が botCheckMaxSpread 未満（毎回ほぼ同じ）
 * - 'streak'：続けて正解した数が botCheckStreak 以上（速い段階まで長く全問正解）
 * 決める時間の印は、数えたゲートが botCheckMinDecisions 以上のときだけつける（短い走りでは判断しない）
 */

export type BotCheckParams = Pick<OnlineConfig, 'botCheckMinDecisions' | 'botCheckFastMs' | 'botCheckFastShare' | 'botCheckMaxSpread' | 'botCheckStreak'>;
export type BotCheckFlag = 'fast' | 'regular' | 'streak';

export interface BotCheckResult {
  /** 決める時間を測れたゲートの数 */
  decisions: number;
  /** 決める時間の中央値（ms。測れなければ null） */
  medianMs: number | null;
  /** botCheckFastMs 未満の割合 */
  fastShare: number;
  /** 決める時間のばらつき（小さいほど毎回同じ。ms と、間隔に合わせた比の小さいほう。測れなければ null） */
  spread: number | null;
  /** 続けて正解した最長 */
  streak: number;
  gates: number;
  flags: BotCheckFlag[];
}

/** 決める時間（ms）と、そのゲートの間隔 */
export function decisionTimes(g: Pick<Game, 'stats' | 'stops'>): { ms: number; intervalMs: number }[] {
  const afterStop = new Set(g.stops.map((s) => s.index + 1));
  const out: { ms: number; intervalMs: number }[] = [];
  for (let i = 1; i < g.stats.length; i++) {
    const s = g.stats[i]!;
    if (afterStop.has(i) || s.lastInputT === null) continue;
    const base = g.stats[i - 1]!.gateT;
    if (s.lastInputT <= base) continue;
    out.push({ ms: s.lastInputT - base, intervalMs: s.intervalMs });
  }
  return out;
}

function median(xs: readonly number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
}

/** 中央値からのずれの中央値 ÷ 中央値（外れ値に強いばらつき） */
function relSpread(xs: readonly number[]): number {
  const m = median(xs);
  if (m <= 0) return 0;
  return median(xs.map((x) => Math.abs(x - m))) / m;
}

export function botCheck(g: Pick<Game, 'stats' | 'stops'>, p: BotCheckParams): BotCheckResult {
  const d = decisionTimes(g);
  const ms = d.map((x) => x.ms);
  let streak = 0;
  let run = 0;
  for (const s of g.stats) {
    run = s.correct ? run + 1 : 0;
    streak = Math.max(streak, run);
  }
  const fastShare = ms.length > 0 ? ms.filter((x) => x < p.botCheckFastMs).length / ms.length : 0;
  const spread = ms.length > 0 ? Math.min(relSpread(ms), relSpread(d.map((x) => x.ms / x.intervalMs))) : null;
  const flags: BotCheckFlag[] = [];
  if (ms.length >= p.botCheckMinDecisions) {
    if (fastShare >= p.botCheckFastShare) flags.push('fast');
    if (spread !== null && spread < p.botCheckMaxSpread) flags.push('regular');
  }
  if (p.botCheckStreak > 0 && streak >= p.botCheckStreak) flags.push('streak');
  return { decisions: ms.length, medianMs: ms.length > 0 ? median(ms) : null, fastShare, spread, streak, gates: g.stats.length, flags };
}
