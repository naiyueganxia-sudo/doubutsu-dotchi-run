import { RULE_VERSION } from '../core/config.ts';
import { ghostEntry, prepareGhost, type GhostRecord, type PreparedGhost } from '../core/ghost.ts';
import type { VersusEntry } from '../core/versus.ts';
import { COURSE_CONFIG_VERSION } from '../course/index.ts';
import { DATA_VERSION } from '../data/index.ts';
import { rankingSetup } from '../net/rankingTarget.ts';
import { courseFactory } from './run.ts';

/**
 * ゴースト CPU（ランキングの記録から作る bot。コアの src/core/ghost.ts）を CPU 対戦の席にする。DOM 非依存。
 * - 記録はランキング担当の RankingClient.fetchGhosts で、対戦の準備のとき（開発者画面・結果画面の「もう一度」）に取る。プレイ中は取らない
 * - 記録は一般向けの1つの設定（OFFICIAL＝ランキングの対象）で遊んだものなので、その設定で再生して確かめる（prepareGhost）
 * - 表示名はランキングの順位（「ランキング3位」）。名前・日時など個人に結びつく情報はもともと届かない
 */

/** 表示名に入れる印（playerSub・playerName でゴーストと見分ける） */
export const GHOST_NAME_PREFIX = 'ランキング';

export function ghostName(rank: number): string {
  return `${GHOST_NAME_PREFIX}${rank}位`;
}

let ctxCache: Parameters<typeof prepareGhost>[1] | null = null;
function ghostContext(): Parameters<typeof prepareGhost>[1] {
  if (!ctxCache) {
    const { cfg, courseCfg } = rankingSetup();
    ctxCache = { cfg, makeCourse: courseFactory(courseCfg), ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
  }
  return ctxCache;
}

export interface GhostSeats {
  entries: VersusEntry[];
  prepared: PreparedGhost[];
}

/** 記録からゴーストの席を作る（1件ずつ記録を再生するので少し重い。対戦の前に1回だけ） */
export function ghostSeats(records: readonly GhostRecord[]): GhostSeats {
  const ctx = ghostContext();
  const prepared = records.map((r) => prepareGhost(r, ctx));
  return { prepared, entries: prepared.map((p) => ghostEntry(p, p.record ? ghostName(p.record.rank) : undefined)) };
}

/** 開発者画面の確認用：どの方式になったかの短い説明 */
export function ghostSummary(p: readonly PreparedGhost[], matchSeed: number): string {
  if (p.length === 0) return '';
  return p
    .map((g) => {
      const r = g.record;
      const how = !r ? '記録が壊れている→CPU' : r.seed === matchSeed >>> 0 && g.verified && g.sameVersion ? 'そのまま再生' : g.mode === 'mimic' ? 'まね' : 'CPU で代用';
      return `${r ? `${r.rank}位` : '?'}：${how}`;
    })
    .join('・');
}
