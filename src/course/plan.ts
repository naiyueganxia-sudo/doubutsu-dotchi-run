import type { Lane } from '../core/config.ts';
import { stream, type Rng } from '../core/rng.ts';
import type { CourseSource, GateContent, LevelOfGate } from '../core/types.ts';
import type { CourseConfig } from './config.ts';
import { DirectionPicker } from './direction.ts';

/**
 * コースの骨組み（Q-41「軽い検証」）。問題の中身を作らずに、ゲートごとの
 * 「正解のレーン」と「予定の難易度」だけを決める。得点はこの2つ（と時刻）で決まる。
 *
 * - 予定の難易度は専用の乱数列 'course.plan' で、1ゲートにつき「問題 → 選択肢」の順に必ず2回引く
 *   （序盤やさしめでも同じ回数を引いて、結果を1に置き換える）
 * - 正解のレーンは 'course.direction'（1ゲート1回）、個性の抽選は 'course.personality'
 * - 決まるもの：シード、コース設定の difficulty・early.levels・direction、levelOf(i)。
 *   問題データ・ジャンル・表現・履歴・直近を避ける設定には左右されない
 * - CourseGenerator も中で同じ CoursePlan を使うので、同じシード・同じ設定なら必ず同じ値になる
 *
 * このファイルは問題データ（src/data）を読み込まない（サーバーの起動時に問題データを作らないため）。
 */

/**
 * ゲート i の難易度レベル。core の LevelOfGate（q と c）に、テンポのレベル level（0始まり）を任意で足したもの。
 * Tempo.stateForGate は level も返すので、そのまま渡せる。level が無いと序盤やさしめ（course.early）は効かない。
 */
export type CourseLevelOf = (index: number) => ReturnType<LevelOfGate> & { level?: number };

/** 予定の難易度の乱数列の名前 */
export const PLAN_STREAM = 'course.plan';
export const DIRECTION_STREAM = 'course.direction';
export const PERSONALITY_STREAM = 'course.personality';

/** ゲート1つの骨組み */
export interface GatePlan {
  index: number;
  answerLane: Lane;
  /** 問題の予定難易度（1〜3） */
  plannedQDiff: number;
  /** 選択肢の予定難易度（1〜3） */
  plannedCDiff: number;
}

export interface CoursePlanOptions {
  seed: number;
  course: CourseConfig;
  levelOf: CourseLevelOf;
}

/** レベル（1始まり）の行の重みで、難易度（1始まり）を抽選 */
export function drawDiff(table: number[][], level: number, rng: Rng): number {
  if (table.length === 0) return 1;
  const row = table[Math.min(table.length, Math.max(1, Math.floor(level))) - 1];
  const k = rng.weighted(row);
  return k < 0 ? 1 : k + 1;
}

/** 骨組みを番号順に作って覚えておく。at(i) はまだ作っていなければ i まで作る */
export class CoursePlan {
  readonly seed: number;
  readonly directionProfile: DirectionPicker['profile'];
  private readonly course: CourseConfig;
  private readonly levelOf: CourseLevelOf;
  private readonly rng: Rng;
  private readonly direction: DirectionPicker;
  private readonly plans: GatePlan[] = [];

  constructor(opts: CoursePlanOptions) {
    this.seed = opts.seed >>> 0;
    this.course = opts.course;
    this.levelOf = opts.levelOf;
    this.rng = stream(this.seed, PLAN_STREAM);
    this.direction = new DirectionPicker(opts.course.direction, stream(this.seed, DIRECTION_STREAM), stream(this.seed, PERSONALITY_STREAM));
    this.directionProfile = this.direction.profile;
  }

  at(index: number): GatePlan {
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`ゲート番号が不正です: ${index}`);
    while (this.plans.length <= index) this.plans.push(this.make(this.plans.length));
    return this.plans[index];
  }

  private make(i: number): GatePlan {
    const c = this.course;
    const lv = this.levelOf(i);
    const early = c.early !== undefined && lv.level !== undefined && lv.level < c.early.levels;
    // 序盤やさしめでも必ず2回引く（乱数の消費を揃える）
    const q = drawDiff(c.difficulty.question, lv.q, this.rng);
    const ch = drawDiff(c.difficulty.choice, lv.c, this.rng);
    return { index: i, answerLane: this.direction.next(), plannedQDiff: early ? 1 : q, plannedCDiff: early ? 1 : ch };
  }
}

/**
 * 問題を作らずに Game で再生するためのコース（ランキング・対戦サーバーの再計算用）。
 * 問題文・選択肢は空、meta の qDiff・cDiff・plannedQDiff・plannedCDiff はどれも予定の値、fallback は空。
 * 得点・判定は answerLane と予定の難易度だけで決まるので、CourseGenerator と同じ結果になる。
 */
export class CourseSkeleton implements CourseSource {
  readonly plan: CoursePlan;
  private readonly gates: GateContent[] = [];

  constructor(opts: CoursePlanOptions) {
    this.plan = new CoursePlan(opts);
  }

  get(index: number): GateContent {
    while (this.gates.length <= index) {
      const p = this.plan.at(this.gates.length);
      this.gates.push({
        index: p.index,
        label: '',
        question: '',
        choices: ['', ''],
        answerLane: p.answerLane,
        meta: {
          rule: 'skeleton',
          genre: 'skeleton',
          questionId: '',
          distractorId: '',
          qRep: 'kanji',
          aRep: 'hira',
          qDiff: p.plannedQDiff,
          cDiff: p.plannedCDiff,
          plannedQDiff: p.plannedQDiff,
          plannedCDiff: p.plannedCDiff,
          pairKey: '',
          answerText: '',
          fallback: [],
        },
      });
    }
    return this.gates[index];
  }
}
