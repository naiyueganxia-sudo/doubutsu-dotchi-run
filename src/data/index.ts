import type { RepKind } from '../core/types.ts';
import { RAW_GROUPS, type RawGroup } from './concepts.ts';
import { hiraToKata } from './kana.ts';
import { TAG_DIMENSIONS, TAGS } from './tags.ts';
import type { Concept, Confuser, Dataset, Rep, TagDef, TagDimension } from './types.ts';

export type { Concept, Confuser, Dataset, Difficulty, Rep, TagDef, TagDimension } from './types.ts';
export { EXTRA_CONFUSERS, KNOWN_HOMOPHONES, RAW_GROUPS } from './concepts.ts';
export { TAGS, TAG_DIMENSIONS } from './tags.ts';
export { hiraToKata, HIRAGANA_RE, KATAKANA_RE } from './kana.ts';

/**
 * データ版。概念の追加・削除、表現・難易度・タグ・候補の変更をしたら上げる。
 * 同じシード・同じコース設定でも、データ版が違えば別のコースになる。
 */
export const DATA_VERSION = 3;

/**
 * 生データ（グループ表）から Dataset を作る。
 * - 大分類・分類のタグをグループから付ける
 * - カタカナをよみから自動生成
 * - 手動の不正解候補を双方向にする（逆向きが登録済みならそちらを優先）
 * - 数値属性：kanjiLen（漢字表記の文字数）、kanaLen（よみの文字数）
 */
export function buildDataset(
  groups: readonly RawGroup[],
  opts: { version?: number; dims?: readonly TagDimension[]; tags?: readonly TagDef[] } = {},
): Dataset {
  const concepts: Concept[] = [];
  for (const g of groups) {
    for (const [id, kanji, hira, kd, ex = {}] of g.items) {
      const reps: Partial<Record<RepKind, Rep>> = {
        kanji: { text: kanji, diff: kd },
        hira: { text: hira, diff: 1 },
        kata: { text: hiraToKata(hira), diff: 1 },
      };
      if (ex.e) reps.emoji = ex.ea ? { text: ex.e, diff: ex.ed ?? 1, ambiguous: true } : { text: ex.e, diff: ex.ed ?? 1 };
      concepts.push({
        id,
        reps,
        tags: [g.domain, g.kind, ...(ex.t ?? [])],
        notTags: [...(ex.not ?? [])],
        synonyms: [...(ex.syn ?? [])],
        related: [...(ex.rel ?? [])],
        attrs: { kanjiLen: [...kanji].length, kanaLen: [...hira].length },
        confusers: (ex.conf ?? []).map(([cid, diff]) => ({ id: cid, diff })),
      });
    }
  }
  // 手動候補を双方向に
  const byId = new Map(concepts.map((c) => [c.id, c]));
  const extra = new Map<string, Confuser[]>();
  for (const c of concepts) {
    for (const cf of c.confusers) {
      const other = byId.get(cf.id);
      if (!other || other.confusers.some((x) => x.id === c.id)) continue;
      const list = extra.get(other.id) ?? [];
      if (!list.some((x) => x.id === c.id)) list.push({ id: c.id, diff: cf.diff });
      extra.set(other.id, list);
    }
  }
  const merged = concepts.map((c) => {
    const add = extra.get(c.id);
    return add ? { ...c, confusers: [...c.confusers, ...add] } : c;
  });
  return {
    version: opts.version ?? DATA_VERSION,
    dims: opts.dims ?? TAG_DIMENSIONS,
    tags: opts.tags ?? TAGS,
    concepts: merged,
  };
}

/** 標準のサンプルデータ */
export const DEFAULT_DATASET: Dataset = buildDataset(RAW_GROUPS);
