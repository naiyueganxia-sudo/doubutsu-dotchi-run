import type { Lane } from './config.ts';
import { Rng, mix, streamSeed } from './rng.ts';
import type { CourseSource, GateContent, LevelOfGate } from './types.ts';

/**
 * テストとシミュレーション用の簡易コース。本物のコース生成（src/course）とは独立。
 * 問題文は飾りで、判定に使うのは answerLane と meta.plannedQDiff / meta.plannedCDiff（得点）だけ。
 * スタブでは予定の難易度と実際の難易度は同じ値にする。
 */

function makeGate(i: number, answerLane: Lane, qDiff: number, cDiff: number): GateContent {
  const ans = `a${i}`;
  const dis = `d${i}`;
  return {
    index: i,
    label: 'よみは？',
    question: `q${i}`,
    choices: answerLane === 0 ? [ans, dis] : [dis, ans],
    answerLane,
    meta: {
      rule: 'match',
      genre: 'stub',
      questionId: `q${i}`,
      distractorId: dis,
      qRep: 'kanji',
      aRep: 'hira',
      qDiff,
      cDiff,
      plannedQDiff: qDiff,
      plannedCDiff: cDiff,
      pairKey: `q${i}|${dis}`,
      answerText: ans,
      fallback: [],
    },
  };
}

/** 正解レーンを配列で固定したコース。配列より先は last（既定は最後の要素）を繰り返す */
export class FixedCourse implements CourseSource {
  private readonly answers: readonly Lane[];
  private readonly diff: (i: number) => { q: number; c: number };

  constructor(answers: readonly Lane[], diff: (i: number) => { q: number; c: number } = () => ({ q: 1, c: 1 })) {
    this.answers = answers;
    this.diff = diff;
  }

  get(i: number): GateContent {
    const a = this.answers.length === 0 ? 0 : this.answers[Math.min(i, this.answers.length - 1)];
    const d = this.diff(i);
    return makeGate(i, a, d.q, d.c);
  }
}

/**
 * シードつきのランダムなコース（sim 用の仮コース）。
 * 正解レーンは独立 50:50。難易度はゲートのレベル（q, c）を上限に、たまに1段やさしいものが混ざる。
 * ゲート i の中身は (seed, i) だけで決まるので、呼ぶ順番に依存しない。
 */
export class RandomCourse implements CourseSource {
  private readonly seed: number;
  private readonly levelOf: LevelOfGate;
  private readonly cache: GateContent[] = [];

  constructor(seed: number, levelOf: LevelOfGate) {
    this.seed = streamSeed(seed, 'stub-course');
    this.levelOf = levelOf;
  }

  get(i: number): GateContent {
    const hit = this.cache[i];
    if (hit) return hit;
    const r = new Rng(mix(this.seed, i));
    const lane: Lane = r.next() < 0.5 ? 0 : 1;
    const lv = this.levelOf(i);
    const q = lv.q > 1 && r.chance(0.3) ? lv.q - 1 : lv.q;
    const c = lv.c > 1 && r.chance(0.3) ? lv.c - 1 : lv.c;
    const g = makeGate(i, lane, q, c);
    this.cache[i] = g;
    return g;
  }
}
