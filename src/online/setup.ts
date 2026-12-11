import { RULE_VERSION, type GameConfig, type VersusConfig } from '../core/config.ts';
import { GateFeed } from '../core/gateFeed.ts';
import { ghostEntry, prepareGhost, type GhostContext, type PreparedGhost } from '../core/ghost.ts';
import { Game } from '../core/game.ts';
import { Tempo } from '../core/tempo.ts';
import type { CourseFactory } from '../core/replay.ts';
import type { CourseSource } from '../core/types.ts';
import type { VersusEntry, VersusSetup } from '../core/versus.ts';
import { courseFactory, DATA_VERSION_STR } from '../app/run.ts';
import { COURSE_CONFIG_VERSION, CourseSkeleton } from '../course/index.ts';
import { DATA_VERSION } from '../data/index.ts';
import { RANKING_VERSION, rankingSetup } from '../net/rankingTarget.ts';
import { ANIMAL_IDS } from '../render/animals.ts';

/**
 * オンライン対戦の組み立て（サーバーとブラウザで同じものを作るための共用部分）。DOM 非依存。
 * 設定は一般向けの設定（ランキングと同じ OFFICIAL、R-10）。自由設定（P-24）は未対応。
 */

/** 版（ルール・データ・コース設定）。サーバーとブラウザで合わなければ対戦しない */
export const ONLINE_VERSION = RANKING_VERSION;

let cached: ReturnType<typeof rankingSetup> | null = null;
function official() {
  cached ??= rankingSetup();
  return cached;
}

/**
 * 問題を作らない骨組みのコース（src/course の CourseSkeleton。Q-41「軽い検証」、2026-12-08）。
 * 得点・CPU・ゴーストは予定の難易度で数えるので、普通のコースと同じ結果になる（core の tests/core-skeleton.test.ts）。
 * サーバーの重い再計算（ゴーストの準備・終わったあとの照合・正解レーンを引く）に使う。画面に出すコースは普通のコース
 */
export function skeletonFactory(): CourseFactory {
  const { courseCfg } = official();
  return (seed, tempo) => new CourseSkeleton({ seed, course: courseCfg, levelOf: (i) => tempo.stateForGate(i) });
}

/**
 * 対戦（core の Versus）の設定。サーバーが判定に使い、テストの再計算にも使う。
 * course 'skeleton' は骨組みのコース（照合用。できごとに問題の中身が入らない）。'full' は普通のコース（対戦中の判定。できごとを人に送る）
 */
export function onlineVersusSetup(seed: number, players: readonly VersusEntry[], vcfg?: VersusConfig, course: 'full' | 'skeleton' = 'full'): VersusSetup {
  const { cfg, courseCfg } = official();
  const makeCourse = course === 'skeleton' ? skeletonFactory() : courseFactory(courseCfg);
  const setup: VersusSetup = { seed: seed >>> 0, cfg, makeCourse, players, animalPool: ANIMAL_IDS, dataVersion: DATA_VERSION_STR };
  if (vcfg) setup.vcfg = vcfg; // なければ core の既定（defaultVersusConfig）
  return setup;
}

/** 自分の走りの予測に使うコース（作り直しのたびにコースを作り直さないよう、対戦ごとに1つ持つ） */
export interface OwnCourse {
  cfg: GameConfig;
  tempo: Tempo;
  course: CourseSource;
}

/** シードから作る普通のコース（サーバーが配るゲートの中身・対戦のあとのコース全体） */
export function onlineOwnCourse(seed: number): OwnCourse {
  const { cfg, courseCfg } = official();
  const tempo = new Tempo(cfg);
  return { cfg, tempo, course: courseFactory(courseCfg)(seed >>> 0, tempo, cfg) };
}

/**
 * 届いたゲートだけのコース（Q-46 ⑤・19章）。対戦中のブラウザはシードを持たず、サーバーが配ったゲートを feed に push して走る。
 * 作り直し（rebuild）も同じ feed で新しい Game を作る（core：同じ feed を何度使ってもよい）
 */
export function onlineFeedCourse(): OwnCourse & { feed: GateFeed } {
  const { cfg } = official();
  const feed = new GateFeed();
  return { cfg, tempo: new Tempo(cfg), course: feed, feed };
}

/** 自分の走りの予測用の Game（Versus の中の1人ぶんと同じ。Game は人ごとに独立なので結果も同じ） */
export function newOwnGame(c: OwnCourse): Game {
  return new Game(c.cfg, c.course, c.tempo, { dataVersion: DATA_VERSION_STR });
}

// ---- ゴースト（ランキングの記録から作る bot。src/core/ghost.ts） ----

let ghostCtx: GhostContext | null = null;

/**
 * 記録を確かめる条件（記録はランキングの対象＝一般向けの設定 OFFICIAL で遊んだもの。対戦も同じ設定）。
 * 記録の再生は骨組みのコースでする（問題を作らないので軽い。結果は普通のコースと同じ。Q-41）
 */
export function onlineGhostContext(): GhostContext {
  if (!ghostCtx) {
    const { cfg } = official();
    ghostCtx = { cfg, makeCourse: skeletonFactory(), ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
  }
  return ghostCtx;
}

/** 記録を調べてゴーストを用意する（記録を1回再生するので少し重い。待ち時間のあいだに済ませる） */
export function prepareOnlineGhosts(records: readonly unknown[]): PreparedGhost[] {
  const ctx = onlineGhostContext();
  return records.map((r) => prepareGhost(r, ctx));
}

/** ゴーストの席（記録の動物を希望に出す。名前は付けない：見せ方は画面と O-14 で決める） */
export function onlineGhostEntry(p: PreparedGhost): VersusEntry {
  return ghostEntry(p);
}
