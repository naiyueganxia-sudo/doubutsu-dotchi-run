import type { RepKind } from '../core/types.ts';

/**
 * 問題データのモデル（指示書 5.1）。
 * 意味を表す安定ID（概念）を中心に、表現（漢字・ひらがな・カタカナ・絵文字）・タグ・属性をぶら下げる。
 * 概念IDは統計・履歴・リベンジで使うので、一度公開したら変えない（変えるなら DATA_VERSION を上げる）。
 */

/** 難易度（1 = やさしい 〜 3 = むずかしい） */
export type Difficulty = 1 | 2 | 3;

/** 1つの表現 */
export interface Rep {
  text: string;
  /** この表現を読む・見分ける難しさ */
  diff: Difficulty;
  /** 意味が1つに定まらない表現（例 🦅＝わし/たか）。問題・選択肢のどちらにも使わない */
  ambiguous?: boolean;
}

/** 手動で登録した紛らわしい不正解候補 */
export interface Confuser {
  id: string;
  /** この組み合わせの選択肢難易度 */
  diff: Difficulty;
}

export interface Concept {
  /** 安定ID（英小文字・数字・_） */
  id: string;
  reps: Partial<Record<RepKind, Rep>>;
  /** 持っているタグ */
  tags: readonly string[];
  /** 「持っていない」と明示したタグ（タグ未登録＝属性なし、とはみなさないため） */
  notTags: readonly string[];
  /** 同じ意味の別概念（別表記など）。同義なら同じ問題で正解と不正解に並べない */
  synonyms: readonly string[];
  /** 関連する概念（同音・字形が似ているなど。不正解候補の手がかり） */
  related: readonly string[];
  /** 数値属性（例：漢字の文字数、かなの文字数） */
  attrs: Readonly<Record<string, number>>;
  /** 手動の不正解候補（双方向に登録済み） */
  confusers: readonly Confuser[];
}

/**
 * タグの次元（種類）。
 * complete = この次元のタグは全概念に漏れなく付いている（付いていなければ「持っていない」と判断してよい）。
 * complete でない次元は、付いていないだけでは「持っていない」とはみなさない（NOT は不明＝選ばない）。
 */
export interface TagDimension {
  id: string;
  label: string;
  complete: boolean;
}

export interface TagDef {
  id: string;
  label: string;
  dim: string;
}

export interface Dataset {
  version: number;
  dims: readonly TagDimension[];
  tags: readonly TagDef[];
  concepts: readonly Concept[];
}
