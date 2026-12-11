/**
 * meta.fallback に記録する文字列（型は readonly string[] のまま、先頭の種類で区別する）。
 *
 * - adjust:…  難易度の調整だけ。候補は足りている（狙いの難易度に無かった／直近を避けた）
 *     adjust:qDiff:3→2      問題の難易度を変えた（下げた・上げた）
 *     adjust:cDiff:3→2      選択肢（不正解）の難易度を変えた（下げた・上げた）
 *     adjust:recentAvoid    直近の問題を避けたせいで問題の難易度が変わった
 * - relax:…   本当の候補不足。条件をゆるめた
 *     relax:qDiffAny:3→2    難易度 1..3 の候補が無く、難易度を問わずに抽選した
 *     relax:tag:1:<条件>     不正解候補のタグ条件を、ゆるい条件の1段目に広げた
 *     relax:recentRepeat:5→2  直近の問題を避けきれず、窓を 5 → 2 に縮めて再出題した
 * - redraw:<概念ID>  不正解候補が見つからず、問題を抽選し直した（その問題ID）
 */
export type FallbackKind = 'adjust' | 'relax' | 'redraw';

export const FB = {
  qDiff: (from: number, to: number) => `adjust:qDiff:${from}→${to}`,
  cDiff: (from: number, to: number) => `adjust:cDiff:${from}→${to}`,
  recentAvoid: () => 'adjust:recentAvoid',
  qDiffAny: (from: number, to: number) => `relax:qDiffAny:${from}→${to}`,
  tag: (step: number, expr: string) => `relax:tag:${step}:${expr}`,
  recentRepeat: (from: number, to: number) => `relax:recentRepeat:${from}→${to}`,
  redraw: (id: string) => `redraw:${id}`,
} as const;

/** 記録1つの種類（知らない形式なら null） */
export function fallbackKind(entry: string): FallbackKind | null {
  const k = entry.slice(0, entry.indexOf(':'));
  return k === 'adjust' || k === 'relax' || k === 'redraw' ? k : null;
}

/** ゲート1つの記録のまとめ：難易度の調整だけか、本当の候補不足があったか */
export function summarizeFallback(fb: readonly string[]): { adjust: boolean; shortage: boolean } {
  let adjust = false;
  let shortage = false;
  for (const e of fb) {
    const k = fallbackKind(e);
    if (k === 'adjust') adjust = true;
    else if (k === 'relax' || k === 'redraw') shortage = true;
  }
  return { adjust, shortage };
}
