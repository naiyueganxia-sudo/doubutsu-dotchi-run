import { RULE_VERSION, type GameConfig, type Lane } from './config.ts';
import { Game, type GameSummary, type InputRecord } from './game.ts';
import { Tempo } from './tempo.ts';
import type { CourseSource } from './types.ts';

/**
 * 操作記録と再計算（第一弾 haniwadoguu/src/core/replay.ts と同じ考え方）。
 * シード・設定・データ版・ルール版・操作記録が同じなら、結果は完全に一致する。
 */

/** 操作記録の上限（約2時間分を十分に収める長さ） */
export const MAX_LOG_LENGTH = 400_000;

/** 再生で進める時間の上限（七福の play_ttl 最大2時間に合わせた暫定値） */
export const DEFAULT_REPLAY_LIMIT_MS = 2 * 60 * 60 * 1000;

/**
 * 入力記録を文字列にする。前の入力との差（ms）×2＋（右なら1）を36進数にして `,` でつなぐ。
 * 時刻が整数msでない・負・時刻が戻っている・長すぎる記録なら null。
 */
export function encodeLog(inputs: readonly InputRecord[]): string | null {
  const out: string[] = [];
  let prev = 0;
  for (const p of inputs) {
    if (!Number.isSafeInteger(p.t) || p.t < prev) return null;
    if (p.lane !== 0 && p.lane !== 1) return null;
    out.push(((p.t - prev) * 2 + p.lane).toString(36));
    prev = p.t;
  }
  const s = out.join(',');
  return s.length > MAX_LOG_LENGTH ? null : s;
}

/** 文字列を入力記録に戻す。形式が正しくなければ null */
export function decodeLog(s: string): InputRecord[] | null {
  if (typeof s !== 'string' || s.length > MAX_LOG_LENGTH) return null;
  if (s === '') return [];
  if (!/^[0-9a-z]{1,10}(,[0-9a-z]{1,10})*$/.test(s)) return null;
  const out: InputRecord[] = [];
  let t = 0;
  for (const tok of s.split(',')) {
    const v = parseInt(tok, 36);
    if (!Number.isSafeInteger(v)) return null;
    t += Math.floor(v / 2);
    if (!Number.isSafeInteger(t)) return null;
    out.push({ t, lane: (v % 2) as Lane });
  }
  return out;
}

/**
 * シードとテンポからコースを作る関数（本番は src/course の生成器、テストや sim はスタブ）。
 * 得点・判定は正解レーンと予定の難易度（meta.plannedQDiff / plannedCDiff）だけで決まる（RULE_VERSION 3、Q-41）ので、
 * ランキング・対戦サーバーの再計算では、問題を作らない骨組みのコース（src/course の CourseSkeleton）を返してよい。
 * 例：(seed, tempo) => new CourseSkeleton({ seed, course, levelOf: (i) => tempo.stateForGate(i) })
 */
export type CourseFactory = (seed: number, tempo: Tempo, cfg: GameConfig) => CourseSource;

export interface ReplaySetup {
  seed: number;
  cfg: GameConfig;
  makeCourse: CourseFactory;
  dataVersion?: string;
}

export interface ReplayResult extends GameSummary {
  seed: number;
  /** 'over' = バリア0で終了 / 'timeLimit' = 上限時間まで進めても終わらなかった */
  ended: 'over' | 'timeLimit';
  /** 記録のうち実際に受け付けられた入力の数（記録が正しければ記録の長さと一致） */
  acceptedInputs: number;
}

/** 設定からゲームを組み立てる（画面・再生・sim で共用） */
export function createGame(setup: ReplaySetup): Game {
  const tempo = new Tempo(setup.cfg);
  const course = setup.makeCourse(setup.seed, tempo, setup.cfg);
  return new Game(setup.cfg, course, tempo, { dataVersion: setup.dataVersion });
}

/**
 * シードと操作記録からゲームを最初から再現する。
 * 最後の入力のあとは終了まで（最長 limitMs まで）進める。入力がなくてもレーンにとどまって判定が続くため。
 */
export function replay(setup: ReplaySetup, log: readonly InputRecord[], limitMs = DEFAULT_REPLAY_LIMIT_MS): ReplayResult & { game: Game } {
  const g = createGame(setup);
  let accepted = 0;
  for (const p of log) {
    if (g.status === 'over' || p.t > limitMs) break;
    if (g.input(p.lane, p.t)) accepted += 1;
  }
  g.advanceTo(limitMs);
  g.drainEvents();
  const sum = g.summary();
  return {
    ...sum,
    ruleVersion: RULE_VERSION,
    seed: setup.seed,
    ended: g.status === 'over' ? 'over' : 'timeLimit',
    acceptedInputs: accepted,
    game: g,
  };
}
