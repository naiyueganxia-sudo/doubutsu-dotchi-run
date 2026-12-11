import { RULE_VERSION } from '../../src/core/config.ts';
import type { Game } from '../../src/core/game.ts';
import { GHOST_VERSION, extractProfile, prepareGhost, type GhostContext, type GhostProfile, type GhostRecord } from '../../src/core/ghost.ts';
import { decodeLog, replay, DEFAULT_REPLAY_LIMIT_MS, type CourseFactory } from '../../src/core/replay.ts';
import { DATA_VERSION_STR } from '../../src/app/run.ts';
import type { CourseConfig } from '../../src/course/config.ts';
import { COURSE_CONFIG_VERSION } from '../../src/course/index.ts';
import { CourseSkeleton } from '../../src/course/plan.ts';
import { DATA_VERSION } from '../../src/data/index.ts';
import { rankingSetup } from '../../src/net/rankingTarget.ts';

/**
 * 送られた操作記録を、整理券のシードとランキングの対象の設定（OFFICIAL）で最初から再計算する（src/core の replay）。
 * ゲーム内の時間の上限は replay の既定（2時間＝七福 play_ttl の最大値。ミス後の停止を含むゲーム内時間で数える）。
 *
 * **軽い検証（Q-41、2026-12-08 ユーザー決定）**：問題の中身は作らず、コースの骨組み（src/course/plan.ts の CourseSkeleton：
 * 正解のレーンと予定の難易度だけ）で再生する。得点・判定はこの2つと時刻だけで決まる（RULE_VERSION 3）ので、
 * 画面の普通のコース（CourseGenerator）と同じ結果になる（tests/core-skeleton.test.ts・server-ranking.test.ts で確認）。
 * コース設定は画面の makeSpec と同じもの（rankingSetup、fitCourseToView 後）。
 */
export const skeletonFactory =
  (courseCfg: CourseConfig): CourseFactory =>
  (seed, tempo) =>
    new CourseSkeleton({ seed, course: courseCfg, levelOf: (i) => tempo.stateForGate(i) });

let setup: ReturnType<typeof rankingSetup> | null = null;

export type VerifyResult =
  | { ok: true; score: number; gates: number; level: number; correct: number; maxCombo: number; playMs: number; game: Game }
  | { ok: false; why: 'log' | 'notOver' | 'zero' | 'score' | 'inputs' };

export function verifyRun(seed: number, log: string, claimedScore: unknown, limitMs = DEFAULT_REPLAY_LIMIT_MS): VerifyResult {
  const presses = decodeLog(log);
  if (!presses) return { ok: false, why: 'log' };
  setup ??= rankingSetup(); // 設定は固定なので1回だけ組み立てる（読むだけで変えない）
  const { cfg, courseCfg } = setup;
  const r = replay({ seed: seed >>> 0, cfg, makeCourse: skeletonFactory(courseCfg), dataVersion: DATA_VERSION_STR }, presses, limitMs);
  // 上限時間まで進めても終わらない記録（途中でやめた・2時間を超える）は登録しない
  if (r.ended !== 'over') return { ok: false, why: 'notOver' };
  // 終了後の入力や受け付けられない入力が混ざった記録は、ブラウザが作る記録ではない
  if (r.acceptedInputs !== presses.length) return { ok: false, why: 'inputs' };
  if (r.score <= 0) return { ok: false, why: 'zero' };
  if (r.score !== claimedScore) return { ok: false, why: 'score' };
  return { ok: true, score: r.score, gates: r.gates, level: r.level, correct: r.correct, maxCombo: r.maxCombo, playMs: r.timeMs, game: r.game };
}

/**
 * ゴーストの傾向（Q-44 の 22、R-49。コアの提案 (a)）：登録のときに、検証で再生したゲームからそのまま抜き出す（再生をやり直さない）。
 * コアの prepareGhost と同じ形・同じ値（GHOST_VERSION 2 は予定の難易度だけを使い、ジャンルを使わないので、骨組みのコースでも同じ。T-92・T-93）。
 */
export function profileOf(v: Extract<VerifyResult, { ok: true }>): GhostProfile {
  return extractProfile(v.game, v.gates);
}

/** 傾向を作り直すときの条件（骨組みのコース × ランキングの対象の設定 × 今の版） */
export function ghostContext(): GhostContext {
  setup ??= rankingSetup();
  return { cfg: setup.cfg, makeCourse: skeletonFactory(setup.courseCfg), ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}

/**
 * 保存した傾向の版が今の GHOST_VERSION と違う（または傾向がない）記録の傾向を、保存した操作記録から作り直す。
 * コアの prepareGhost（記録を再生して得点・ゲート数を照合 → extractProfile）を使う。照合できなければ null。
 */
export function rebuildProfile(rec: GhostRecord): GhostProfile | null {
  const p = prepareGhost(rec, ghostContext());
  return p.verified && p.profile && p.profile.version === GHOST_VERSION ? p.profile : null;
}
