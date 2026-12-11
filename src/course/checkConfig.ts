import { DEFAULT_DATASET } from '../data/index.ts';
import type { Dataset } from '../data/types.ts';
import { COURSE_CONFIG_VERSION, type CourseConfig } from './config.ts';
import { DataIndex } from './dataIndex.ts';
import { RULES } from './rules.ts';
import { tagsInExpr, toTagExpr, type TagExprSrc } from './tagExpr.ts';

/**
 * コース設定の点検（開発者画面で設定を変えたときに表示する用）。
 * 問題があれば日本語の説明を返す。空配列なら問題なし。
 * error = 生成できない／warn = 生成はできるが意図と違うかもしれない
 */
export function checkCourseConfig(cfg: CourseConfig, data: Dataset = DEFAULT_DATASET): { level: 'error' | 'warn'; msg: string }[] {
  const out: { level: 'error' | 'warn'; msg: string }[] = [];
  const idx = new DataIndex(data);
  if (cfg.version !== COURSE_CONFIG_VERSION) out.push({ level: 'warn', msg: `コース設定の版 ${cfg.version} が現在の版 ${COURSE_CONFIG_VERSION} と違います` });
  for (const r of cfg.rules.options) if (!RULES[r]) out.push({ level: 'error', msg: `出題ルール「${r}」はありません` });

  const checkExpr = (where: string, src: TagExprSrc) => {
    try {
      const e = toTagExpr(src);
      for (const t of tagsInExpr(e)) if (!idx.isKnownTag(t)) out.push({ level: 'warn', msg: `${where}: タグ「${t}」は登録されていません（どの概念も合いません）` });
      return e;
    } catch (err) {
      out.push({ level: 'error', msg: `${where}: ${(err as Error).message}` });
      return null;
    }
  };

  const opts = { rejectAmbiguousQuestion: cfg.validation.rejectAmbiguousQuestion };
  const { avoidRecentQuestions: recentN, recentConceptFactor, ...weights } = cfg.history;
  for (const g of cfg.genres.options) {
    const a = checkExpr(`ジャンル「${g.label}」の正解条件`, g.answer);
    checkExpr(`ジャンル「${g.label}」の不正解候補条件`, g.distractor);
    g.relax.forEach((r, k) => checkExpr(`ジャンル「${g.label}」のゆるい条件${k + 1}`, r));
    if (!a) continue;
    for (const rep of cfg.reps.options) {
      for (const ruleId of cfg.rules.options) {
        const rule = RULES[ruleId];
        if (!rule) continue;
        const n = idx.select(a).filter((c) => rule.canAsk(idx, c, rep.q, rep.a, opts)).length;
        if (n === 0) out.push({ level: 'error', msg: `ジャンル「${g.label}」× ${rep.q}→${rep.a}：出せる問題がありません` });
        else if (n < 5) out.push({ level: 'warn', msg: `ジャンル「${g.label}」× ${rep.q}→${rep.a}：出せる問題が ${n} 個だけです` });
        if (n > 0 && n <= recentN)
          out.push({
            level: 'warn',
            msg: `ジャンル「${g.label}」× ${rep.q}→${rep.a}：出せる問題 ${n} 個が「直近${recentN}問は同じ問題を出さない」に足りず、再出題が起きます`,
          });
      }
    }
  }

  for (const [name, table] of [
    ['問題難易度', cfg.difficulty.question],
    ['選択肢難易度', cfg.difficulty.choice],
  ] as const) {
    if (table.length === 0) out.push({ level: 'error', msg: `${name}の重み表が空です` });
    table.forEach((row, k) => {
      if (row.length === 0 || row.every((w) => !(w > 0))) out.push({ level: 'error', msg: `${name}の重み表 レベル${k + 1} に正の重みがありません` });
    });
  }
  for (const [name, h] of Object.entries(weights)) {
    if (!(h.minFactor > 0)) out.push({ level: 'warn', msg: `履歴（${name}）の minFactor が0以下です。0にはせず下限値で扱います` });
  }
  if (!(Number.isInteger(recentN) && recentN >= 0))
    out.push({ level: 'error', msg: `直近の再出題を避ける問数 ${recentN} は0以上の整数にしてください` });
  if (cfg.early) {
    const { levels, minRecent } = cfg.early;
    if (!(Number.isInteger(levels) && levels >= 0)) out.push({ level: 'error', msg: `序盤やさしめのレベル数 ${levels} は0以上の整数にしてください` });
    if (!(Number.isInteger(minRecent) && minRecent >= 0)) out.push({ level: 'error', msg: `序盤やさしめの minRecent ${minRecent} は0以上の整数にしてください` });
    if (levels === 0) out.push({ level: 'warn', msg: '序盤やさしめのレベル数が0です（効果なし。無効にするなら early を付けない）' });
  }
  if (!(recentConceptFactor > 0 && recentConceptFactor <= 1))
    out.push({ level: 'warn', msg: `直近に出た概念の重み ${recentConceptFactor} は0より大きく1以下にしてください（範囲外は丸めます）` });
  return out;
}
