import type { TagDef, TagDimension } from './types.ts';

/** タグの次元。complete の意味は types.ts の TagDimension を参照 */
export const TAG_DIMENSIONS: readonly TagDimension[] = [
  { id: 'domain', label: '大分類', complete: true },
  { id: 'kind', label: '分類', complete: true },
  { id: 'habitat', label: 'すみか', complete: false },
  { id: 'use', label: '用途', complete: false },
  { id: 'radical', label: '部首', complete: false },
];

/**
 * タグ一覧。タグ条件の式（例「魚類 AND 海」）ではこの id をそのまま書く。
 * - domain・kind は全概念にちょうど1つずつ付ける（テストで確認）
 * - habitat・use・radical は付いているものだけ（付いていない＝不明）
 * - radical は「その語のすべての漢字がその部首」のときだけ付ける
 */
export const TAGS: readonly TagDef[] = [
  { id: 'いきもの', label: 'いきもの', dim: 'domain' },
  { id: 'たべもの', label: 'たべもの', dim: 'domain' },
  { id: 'みのまわり', label: 'みのまわり', dim: 'domain' },
  { id: 'しぜん', label: 'しぜん', dim: 'domain' },

  { id: '哺乳類', label: '哺乳類', dim: 'kind' },
  { id: '鳥類', label: '鳥', dim: 'kind' },
  { id: '魚類', label: '魚', dim: 'kind' },
  { id: '海の生き物', label: '海の生き物（魚以外）', dim: 'kind' },
  { id: '虫', label: '虫', dim: 'kind' },
  { id: 'は虫類・両生類', label: 'は虫類・両生類', dim: 'kind' },
  { id: '果物', label: '果物', dim: 'kind' },
  { id: '野菜', label: '野菜', dim: 'kind' },
  { id: '乗り物', label: '乗り物', dim: 'kind' },
  { id: '道具', label: '道具', dim: 'kind' },
  { id: 'からだ', label: 'からだ', dim: 'kind' },
  { id: '天気・自然', label: '天気・自然', dim: 'kind' },
  { id: '植物', label: '植物', dim: 'kind' },

  { id: '海', label: '海にすむ', dim: 'habitat' },
  { id: '川', label: '川・湖にすむ', dim: 'habitat' },

  { id: '食材', label: '食材になる', dim: 'use' },

  { id: '部首:魚', label: '魚へん', dim: 'radical' },
  { id: '部首:虫', label: '虫の部首', dim: 'radical' },
  { id: '部首:鳥', label: '鳥の部首', dim: 'radical' },
  { id: '部首:木', label: '木の部首', dim: 'radical' },
  { id: '部首:艹', label: 'くさかんむり', dim: 'radical' },
  { id: '部首:犭', label: 'けものへん', dim: 'radical' },
  { id: '部首:月', label: 'にくづき', dim: 'radical' },
  { id: '部首:雨', label: 'あめかんむり', dim: 'radical' },
];
