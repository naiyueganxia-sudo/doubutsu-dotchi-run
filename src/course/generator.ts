import { LEFT } from '../core/config.ts';
import { hashString, stream, type Rng } from '../core/rng.ts';
import type { CourseSource, GateContent, LevelOfGate } from '../core/types.ts';
import { DEFAULT_DATASET } from '../data/index.ts';
import type { Concept, Dataset } from '../data/types.ts';
import { choiceDiff } from './choiceDiff.ts';
import { COURSE_CONFIG_VERSION, DEFAULT_LABELS, type CourseConfig, type GenreDef, type RepPair } from './config.ts';
import { DataIndex } from './dataIndex.ts';
import { FB } from './fallback.ts';
import { History, pairKey } from './history.ts';
import { CoursePlan, DIRECTION_STREAM, PERSONALITY_STREAM, PLAN_STREAM, type CourseLevelOf } from './plan.ts';
import { defaultCourseConfig } from './presets.ts';
import { getRule, type QuestionRule } from './rules.ts';
import { Selector } from './selector.ts';
import { formatTagExpr, toTagExpr, type TagExpr } from './tagExpr.ts';

export type { CourseLevelOf } from './plan.ts';
export { drawDiff } from './plan.ts';

export interface CourseGeneratorOptions {
  seed: number;
  course: CourseConfig;
  levelOf: CourseLevelOf;
  data?: Dataset;
}

/** フォールバックを使い切っても問題を作れなかった */
export class CourseGenerationError extends Error {
  index = -1;
  trail: readonly string[] = [];
}

/** 乱数列の名前（用途ごとに独立） */
export const COURSE_STREAMS = {
  genre: 'course.genre',
  rep: 'course.rep',
  rule: 'course.rule',
  question: 'course.question',
  choice: 'course.choice',
  direction: DIRECTION_STREAM,
  personality: PERSONALITY_STREAM,
  /** 予定の難易度（plan.ts） */
  plan: PLAN_STREAM,
} as const;

interface ParsedGenre {
  def: GenreDef;
  answer: TagExpr;
  /** [不正解候補の条件, ...ゆるい条件] */
  distractorSteps: TagExpr[];
}

/**
 * コース生成器（CourseSource の実装）。
 * ゲートは番号順に1つずつ作り、作ったものは変えない。get(i) はまだ作っていなければ i まで作る。
 * 難易度はゲート番号から levelOf(i) で決まる（いつ呼ばれたかに依存しない）。
 *
 * 1ゲートの手順：
 *   1. ジャンル・表現・ルールを切替ポリシーで決める（それぞれ別の乱数列）
 *   2. 予定の問題難易度・選択肢難易度と正解のレーンを骨組み（CoursePlan、専用の乱数列）から取る
 *   3. 問題の概念を履歴の重みつきで抽選。直近 avoidRecentQuestions 問に出たものは原則除き、
 *      その難易度がなければ下げる → 上げる → それでも無いときだけ直近の再出題を許す
 *   4. 不正解候補を抽選：難易度を下げる →（設定で）上げる → タグ条件を緩める
 *   5. 見つからなければ別の問題を抽選（maxQuestionRedraws 回まで）→ それでもだめなら例外
 *   6. 正解のレーンは骨組みの値。ルールの検証（正解がちょうど1つ）を通ったものだけを採用
 */
export class CourseGenerator implements CourseSource {
  readonly seed: number;
  readonly course: CourseConfig;
  readonly index: DataIndex;
  readonly directionProfile: CoursePlan['directionProfile'];
  /** 骨組み（正解のレーン・予定の難易度）。CourseSkeleton と同じ値 */
  readonly plan: CoursePlan;
  private readonly levelOf: CourseLevelOf;
  private readonly gates: GateContent[] = [];
  private readonly genres: Selector<ParsedGenre>;
  private readonly reps: Selector<RepPair>;
  private readonly rules: Selector<string>;
  private readonly rngQ: Rng;
  private readonly rngC: Rng;
  private readonly histQ = new History();
  private readonly histD = new History();
  private readonly histPair = new History();
  private readonly poolCache = new Map<string, readonly Concept[]>();
  /** ゲートごとの問題ID・不正解ID（番号順） */
  private readonly qIds: string[] = [];
  private readonly dIds: string[] = [];

  constructor(opts: CourseGeneratorOptions) {
    this.seed = opts.seed >>> 0;
    this.course = opts.course;
    this.levelOf = opts.levelOf;
    this.index = new DataIndex(opts.data ?? DEFAULT_DATASET);
    const c = this.course;
    const parsed: ParsedGenre[] = c.genres.options.map((g) => ({
      def: g,
      answer: toTagExpr(g.answer),
      distractorSteps: [toTagExpr(g.distractor), ...g.relax.map(toTagExpr)],
    }));
    for (const r of c.rules.options) getRule(r); // 未登録のルールなら即エラー
    this.genres = new Selector({ ...c.genres, options: parsed }, stream(this.seed, COURSE_STREAMS.genre));
    this.reps = new Selector(c.reps, stream(this.seed, COURSE_STREAMS.rep));
    this.rules = new Selector(c.rules, stream(this.seed, COURSE_STREAMS.rule));
    this.rngQ = stream(this.seed, COURSE_STREAMS.question);
    this.rngC = stream(this.seed, COURSE_STREAMS.choice);
    this.plan = new CoursePlan({ seed: this.seed, course: c, levelOf: this.levelOf });
    this.directionProfile = this.plan.directionProfile;
  }

  /** 再現に必要な情報をまとめた文字列（統計・結果の記録用） */
  signature(): string {
    return `d${this.index.data.version}-c${COURSE_CONFIG_VERSION}-${this.course.id}-${hashString(JSON.stringify(this.course)).toString(16)}-s${this.seed}`;
  }

  get(index: number): GateContent {
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`ゲート番号が不正です: ${index}`);
    while (this.gates.length <= index) this.gates.push(this.generate(this.gates.length));
    return this.gates[index];
  }

  /** 生成済みのゲート数 */
  get generatedCount(): number {
    return this.gates.length;
  }

  private generate(i: number): GateContent {
    const c = this.course;
    const lv = this.levelOf(i);
    const genre = this.genres.at(i);
    const rep = this.reps.at(i);
    const ruleId = this.rules.at(i);
    const rule = getRule(ruleId);
    const early = c.early !== undefined && lv.level !== undefined && lv.level < c.early.levels;
    // 狙いの難易度・正解のレーンは骨組み（専用の乱数列）から。問題・不正解の乱数列は選ぶことだけに使う
    const plan = this.plan.at(i);
    const qTarget = plan.plannedQDiff;
    const cTarget = plan.plannedCDiff;
    const opts = { rejectAmbiguousQuestion: c.validation.rejectAmbiguousQuestion };

    const trail: string[] = [];
    const tried = new Set<string>();
    const maxRedraws = Math.max(0, Math.floor(c.fallback.maxQuestionRedraws));
    for (let attempt = 0; attempt <= maxRedraws; attempt++) {
      const fb: string[] = attempt > 0 ? [...trail] : [];
      const q = (early && this.pickEarlyQuestion(i, genre, rep, rule, tried, fb)) || this.pickQuestion(i, genre, rep, rule, qTarget, tried, fb);
      if (!q) break;
      const d = this.pickDistractor(i, genre, rep, rule, q.concept, cTarget, fb);
      if (d) {
        const texts = rule.build(q.concept, d.concept, rep.q, rep.a);
        const answerLane = plan.answerLane;
        const choices: readonly [string, string] =
          answerLane === LEFT ? [texts.answerText, texts.distractorText] : [texts.distractorText, texts.answerText];
        const why = rule.check(this.index, texts.question, choices, answerLane, opts);
        if (why.length > 0) {
          // pickDistractor で同じ検証を通しているので、ここに来たら生成器の不具合
          throw new Error(`内部エラー：検証に通らないゲート ${i}: ${why.join(',')}`);
        }
        const pk = pairKey(ruleId, q.concept.id, d.concept.id);
        this.histQ.record(q.concept.id, i);
        this.qIds.push(q.concept.id);
        this.dIds.push(d.concept.id);
        this.histD.record(d.concept.id, i);
        this.histPair.record(pk, i);
        return {
          index: i,
          label: this.label(ruleId, rep),
          question: texts.question,
          choices,
          answerLane,
          meta: {
            rule: ruleId,
            genre: genre.def.id,
            questionId: q.concept.id,
            distractorId: d.concept.id,
            qRep: rep.q,
            aRep: rep.a,
            qDiff: q.qDiff,
            cDiff: d.diff,
            plannedQDiff: plan.plannedQDiff,
            plannedCDiff: plan.plannedCDiff,
            pairKey: pk,
            answerText: texts.answerText,
            fallback: fb,
          },
        };
      }
      tried.add(q.concept.id);
      trail.push(FB.redraw(q.concept.id));
    }
    const err = new CourseGenerationError(
      `ゲート ${i}: ジャンル「${genre.def.label}」${rep.q}→${rep.a} で問題を作れませんでした（${trail.join(', ') || '問題の候補なし'}）`,
    );
    err.index = i;
    err.trail = trail;
    throw err;
  }

  private label(ruleId: string, rep: RepPair): string {
    const l = { ...DEFAULT_LABELS, ...this.course.labels };
    return l[`${ruleId}:${rep.q}>${rep.a}`] ?? l[`${ruleId}:*>${rep.a}`] ?? l[ruleId] ?? ruleId;
  }

  /** ジャンル×表現×ルールで問題にできる概念（データ順） */
  private questionPool(genre: ParsedGenre, rep: RepPair, rule: QuestionRule): readonly Concept[] {
    const key = `${genre.def.id}|${formatTagExpr(genre.answer)}|${rep.q}>${rep.a}|${rule.id}`;
    let pool = this.poolCache.get(key);
    if (!pool) {
      const opts = { rejectAmbiguousQuestion: this.course.validation.rejectAmbiguousQuestion };
      pool = this.index.select(genre.answer).filter((c) => rule.canAsk(this.index, c, rep.q, rep.a, opts));
      this.poolCache.set(key, pool);
    }
    return pool;
  }

  private recentWindow(): number {
    return Math.max(0, Math.floor(this.course.history.avoidRecentQuestions ?? 0));
  }

  /** 直近 n ゲートに出た問題ID */
  private recentQuestionIds(i: number, n: number): Set<string> {
    const out = new Set<string>();
    for (let k = Math.max(0, i - n); k < i; k++) out.add(this.qIds[k]);
    return out;
  }

  /** 直近 avoidRecentQuestions ゲートの選択肢・問題に出た概念の重みの倍率 */
  private recentConceptWeight(i: number): (id: string) => number {
    const f = Math.min(1, Math.max(1e-6, this.course.history.recentConceptFactor ?? 1));
    const seen = new Set<string>();
    for (let k = Math.max(0, i - this.recentWindow()); k < i; k++) {
      seen.add(this.qIds[k]);
      seen.add(this.dIds[k]);
    }
    return (id) => (seen.has(id) ? f : 1);
  }

  /**
   * 序盤やさしめの問題：難易度1の中で直近 N を避ける → 窓を minRecent まで縮める。
   * 見つからなければ null（通常の pickQuestion が難易度1を狙って上の難易度へ進む）。
   */
  private pickEarlyQuestion(
    i: number,
    genre: ParsedGenre,
    rep: RepPair,
    rule: QuestionRule,
    tried: ReadonlySet<string>,
    fb: string[],
  ): { concept: Concept; qDiff: number } | null {
    const qd = (c: Concept) => Math.max(c.reps[rep.q]!.diff, c.reps[rep.a]!.diff);
    const easy = this.questionPool(genre, rep, rule).filter((c) => !tried.has(c.id) && qd(c) === 1);
    if (easy.length === 0) return null;
    const hw = this.course.history.question;
    const rw = this.recentConceptWeight(i);
    const n = this.recentWindow();
    const floor = Math.min(n, Math.max(0, Math.floor(this.course.early?.minRecent ?? 0)));
    for (let w = n; w >= floor; w--) {
      const recent = this.recentQuestionIds(i, w);
      const cands = easy.filter((c) => !recent.has(c.id));
      if (cands.length === 0) continue;
      if (w < n) fb.push(FB.recentRepeat(n, w));
      const c = cands[this.rngQ.weighted(cands.map((x) => this.histQ.factor(x.id, i, hw) * rw(x.id)))];
      return { concept: c, qDiff: 1 };
    }
    return null;
  }

  /**
   * 問題の概念を抽選する。
   *   1. 直近 N（avoidRecentQuestions）ゲートに出ていない候補から：狙った難易度 → 下の難易度 → 上の難易度
   *   2. それでもなければ窓を N-1, N-2, … と縮めて同じ手順（＝なるべく前に出たものを再出題。禁止はしない）
   * 重みは履歴（history.question）× 直近に出た概念（recentConceptFactor）。
   * meta.fallback の記録（fallback.ts）：難易度を変えたら `adjust:qDiff:3→2`、直近を避けたせいで難易度が変わったら `adjust:recentAvoid`、
   * 再出題を許したら `relax:recentRepeat:5→2`（縮めた窓）。
   */
  private pickQuestion(
    i: number,
    genre: ParsedGenre,
    rep: RepPair,
    rule: QuestionRule,
    target: number,
    tried: ReadonlySet<string>,
    fb: string[],
  ): { concept: Concept; qDiff: number } | null {
    const pool = this.questionPool(genre, rep, rule).filter((c) => !tried.has(c.id));
    if (pool.length === 0) return null;
    const qd = (c: Concept) => Math.max(c.reps[rep.q]!.diff, c.reps[rep.a]!.diff);
    const hw = this.course.history.question;
    const rw = this.recentConceptWeight(i);
    const pick = (cands: Concept[]) => cands[this.rngQ.weighted(cands.map((c) => this.histQ.factor(c.id, i, hw) * rw(c.id)))];
    const order: number[] = [];
    for (let t = target; t >= 1; t--) order.push(t);
    for (let t = target + 1; t <= 3; t++) order.push(t);
    const n = this.recentWindow();
    for (let w = n; w >= 0; w--) {
      const recent = this.recentQuestionIds(i, w);
      const fresh = pool.filter((c) => !recent.has(c.id));
      if (fresh.length === 0) continue;
      const note: string[] = [];
      if (w < n) note.push(FB.recentRepeat(n, w));
      let skipped = false;
      for (const t of order) {
        const cands = fresh.filter((c) => qd(c) === t);
        if (cands.length > 0) {
          if (t !== target) fb.push(FB.qDiff(target, t));
          if (skipped) fb.push(FB.recentAvoid());
          fb.push(...note);
          const c = pick(cands);
          return { concept: c, qDiff: qd(c) };
        }
        if (pool.some((c) => qd(c) === t)) skipped = true;
      }
      // 難易度が 1..3 の外にあるデータだけが残った場合
      const c = pick(fresh);
      fb.push(FB.qDiffAny(target, qd(c)), ...note);
      return { concept: c, qDiff: qd(c) };
    }
    return null; // w = 0 で fresh = pool なのでここには来ない
  }

  private pickDistractor(
    i: number,
    genre: ParsedGenre,
    rep: RepPair,
    rule: QuestionRule,
    q: Concept,
    target: number,
    fb: string[],
  ): { concept: Concept; diff: number } | null {
    const cfg = this.course.distractor;
    const opts = { rejectAmbiguousQuestion: this.course.validation.rejectAmbiguousQuestion };
    const rw = this.recentConceptWeight(i);
    const manualIds = cfg.useManual ? new Set(q.confusers.map((x) => x.id)) : new Set<string>();
    const order: number[] = [];
    for (let t = target; t >= 1; t--) order.push(t);
    if (this.course.fallback.allowHigherChoiceDiff) for (let t = target + 1; t <= 3; t++) order.push(t);

    for (let step = 0; step < genre.distractorSteps.length; step++) {
      const expr = genre.distractorSteps[step];
      const inTag = new Set(this.index.select(expr).map((c) => c.id));
      const cands: { concept: Concept; diff: number; manual: boolean }[] = [];
      for (const c of this.index.concepts) {
        if (c.id === q.id) continue;
        const isManual = manualIds.has(c.id);
        const tagOk = inTag.has(c.id) || (isManual && cfg.manualBypassTag);
        if (!tagOk) continue;
        if (!isManual && !cfg.useAuto) continue;
        if (this.index.sameMeaning(c.id, q.id)) continue;
        if (!rule.canBeDistractor(this.index, c, rep.a)) continue;
        const t = rule.build(q, c, rep.q, rep.a);
        if (rule.check(this.index, t.question, [t.answerText, t.distractorText], LEFT, opts).length > 0) continue;
        const d = choiceDiff(q, c, rep.q, rep.a, this.course.distractor.auto, cfg.useManual);
        cands.push({ concept: c, diff: d.diff, manual: d.manual });
      }
      for (const t of order) {
        const at = cands.filter((x) => x.diff === t);
        if (at.length === 0) continue;
        const h = this.course.history;
        const w = at.map(
          (x) =>
            (x.manual ? cfg.manualWeight : 1) *
            this.histD.factor(x.concept.id, i, h.distractor) *
            this.histPair.factor(pairKey(rule.id, q.id, x.concept.id), i, h.pair) *
            rw(x.concept.id),
        );
        const k = this.rngC.weighted(w);
        if (k < 0) continue;
        if (step > 0) fb.push(FB.tag(step, formatTagExpr(expr)));
        if (t !== target) fb.push(FB.cDiff(target, t));
        return { concept: at[k].concept, diff: t };
      }
    }
    return null;
  }
}

/** 標準のコース（sim などから使う） */
export function createCourse(seed: number, levelOf: LevelOfGate, course: CourseConfig = defaultCourseConfig(), data?: Dataset): CourseGenerator {
  return new CourseGenerator({ seed, course, levelOf, data });
}

