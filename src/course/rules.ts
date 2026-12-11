import type { Lane } from '../core/config.ts';
import type { RepKind } from '../core/types.ts';
import type { Concept } from '../data/types.ts';
import type { DataIndex } from './dataIndex.ts';

export interface BuiltTexts {
  question: string;
  answerText: string;
  distractorText: string;
}

export interface RuleCheckOptions {
  rejectAmbiguousQuestion: boolean;
}

/**
 * 出題ルール（指示書 5.2「出題ルールは独立管理」）。
 * 初期は「一致」だけ。不一致・分類・除外・属性判定・比較などは、このインターフェースで追加する。
 * check は生成器から独立した妥当性検証で、正解がちょうど1つでなければ理由を返す（空配列 = OK）。
 */
export interface QuestionRule {
  id: string;
  /** 問題として出せる概念か（表現があり、曖昧でない） */
  canAsk(idx: DataIndex, c: Concept, qRep: RepKind, aRep: RepKind, opts: RuleCheckOptions): boolean;
  /** 不正解候補にできる概念か */
  canBeDistractor(idx: DataIndex, c: Concept, aRep: RepKind): boolean;
  build(correct: Concept, distractor: Concept, qRep: RepKind, aRep: RepKind): BuiltTexts;
  check(
    idx: DataIndex,
    question: string,
    choices: readonly [string, string],
    answerLane: Lane,
    opts: RuleCheckOptions,
  ): string[];
}

/**
 * 一致：問題の表現が指す概念と同じ意味の選択肢が正解（例：河豚 → ふぐ、🐡 → 河豚）。
 * 「同じ意味」は同義クラス（synonyms）で判定する。
 */
export const MATCH_RULE: QuestionRule = {
  id: 'match',
  canAsk(idx, c, qRep, aRep, opts) {
    const q = c.reps[qRep];
    const a = c.reps[aRep];
    if (!q || !a || q.ambiguous || a.ambiguous || qRep === aRep) return false;
    if (opts.rejectAmbiguousQuestion && idx.classesOfText(q.text).size > 1) return false;
    return true;
  },
  canBeDistractor(_idx, c, aRep) {
    const a = c.reps[aRep];
    return !!a && !a.ambiguous;
  },
  build(correct, distractor, qRep, aRep) {
    return {
      question: correct.reps[qRep]!.text,
      answerText: correct.reps[aRep]!.text,
      distractorText: distractor.reps[aRep]!.text,
    };
  },
  check(idx, question, choices, answerLane, opts) {
    const why: string[] = [];
    if (choices[0] === choices[1]) why.push('same-display');
    for (const t of [question, ...choices]) if (idx.ambiguousTexts.has(t)) why.push(`ambiguous-rep:${t}`);
    const qc = idx.classesOfText(question);
    if (qc.size === 0) why.push('unknown-question');
    if (opts.rejectAmbiguousQuestion && qc.size > 1) why.push('question-multi');
    const ok = choices.map((ch) => {
      const cc = idx.classesOfText(ch);
      for (const k of cc) if (qc.has(k)) return true;
      return false;
    });
    const n = ok.filter(Boolean).length;
    if (n !== 1) why.push(n === 0 ? 'no-correct' : 'multiple-correct');
    else if (!ok[answerLane]) why.push('wrong-lane');
    return why;
  },
};

export const RULES: Readonly<Record<string, QuestionRule>> = { match: MATCH_RULE };

export function getRule(id: string): QuestionRule {
  const r = RULES[id];
  if (!r) throw new Error(`出題ルール「${id}」はありません（${Object.keys(RULES).join(', ')}）`);
  return r;
}
