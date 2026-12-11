import { RULE_VERSION, cloneConfig, defaultConfig, type GameConfig } from '../core/config.ts';
import { COURSE_CONFIG_VERSION, coursePreset, type CourseConfig } from '../course/index.ts';
import { DATA_VERSION } from '../data/index.ts';
import { applyPlaytest } from '../app/playtest.ts';
import { OFFICIAL, OFFICIAL_BEST_KEY, fitCourseToView, type RunRecord, type RunSpec } from '../app/run.ts';
import { applyInterval } from '../app/spacing.ts';

/**
 * みんなのランキングの対象。ブラウザとサーバーで共用する。DOM に依存しない。
 *
 * ユーザー決定（2026-12-01、R-10）：「一つの設定のみにしてランキング」→ ランキングは1つだけで、
 * 対象は一般向けの設定 OFFICIAL（標準テンポ・ミックス・試遊パターン ① 既定・時間の間隔「最初広め・加速強め」）で遊んだプレイ。
 * 見た目だけの設定（扉の距離・形・動物など）は関係しない。
 * 開発者設定・同じシードの再挑戦・途中でやめたプレイは対象外（rankingEligibility）。
 */

export const RANKING_LABEL = 'みんなのランキング';

/** 記録の版（ルール・データ・コース設定）。サーバーの記録と端末の自己ベストのキーの両方に入る */
export const RANKING_VERSION = `r${RULE_VERSION}-d${DATA_VERSION}-c${COURSE_CONFIG_VERSION}`;

/** 端末内の自己ベストのキー（src/app の records.best のキー）。ランキングの対象と同じ設定 */
export const RANKING_BEST_KEY = OFFICIAL_BEST_KEY;

/**
 * ランキングの対象の設定（サーバーの再計算で使う）。画面の makeSpec（通常プレイ）と同じ組み立て方
 * （テスト ranking-target で makeSpec の結果と一致することを確かめている）。
 */
export function rankingSetup(): { cfg: GameConfig; courseCfg: CourseConfig } {
  const o = OFFICIAL;
  const applied = applyPlaytest(o.playtest, applyInterval(o.interval, defaultConfig(o.tempo)), coursePreset(o.coursePreset));
  const cfg = cloneConfig(applied.cfg);
  return { cfg, courseCfg: fitCourseToView(applied.courseCfg, cfg) };
}

/** プレイの条件がランキングの対象の設定か */
export function isOfficialSpec(spec: Pick<RunSpec, 'category' | 'tempoId' | 'coursePresetId' | 'playtest' | 'interval'>): boolean {
  const o = OFFICIAL;
  return spec.category === 'normal' && spec.tempoId === o.tempo && spec.coursePresetId === o.coursePreset && spec.playtest === o.playtest && spec.interval === o.interval;
}

export type IneligibleReason =
  /** 開発者設定で遊んだ */
  | 'dev'
  /** 同じコースで再挑戦（同じシード） */
  | 'sameSeed'
  /** 途中でやめた・エラーで終わった */
  | 'quit'
  /** 0点 */
  | 'zero'
  /** 一般向けの設定と違う（通常プレイでは起きない。念のため） */
  | 'setting'
  /** 整理券（サーバーのシード）がない：通信できなかった */
  | 'noTicket';

export type Eligibility = { ok: true } | { ok: false; reason: IneligibleReason };

/**
 * そのプレイをみんなのランキングに登録できるか。
 * ticketSeed：そのプレイを整理券のシードで始めたならそのシード（なければ null）。spec.seed と一致しないと登録できない
 */
export function rankingEligibility(
  spec: Pick<RunSpec, 'category' | 'sameSeed' | 'seed' | 'tempoId' | 'coursePresetId' | 'playtest' | 'interval'>,
  endReason: RunRecord['endReason'],
  score: number,
  ticketSeed: number | null,
): Eligibility {
  if (spec.category !== 'normal') return { ok: false, reason: 'dev' };
  if (spec.sameSeed) return { ok: false, reason: 'sameSeed' };
  if (endReason !== 'barrier') return { ok: false, reason: 'quit' };
  if (score <= 0) return { ok: false, reason: 'zero' };
  if (!isOfficialSpec(spec)) return { ok: false, reason: 'setting' };
  if (ticketSeed === null || (ticketSeed >>> 0) !== (spec.seed >>> 0)) return { ok: false, reason: 'noTicket' };
  return { ok: true };
}
