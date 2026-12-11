import type { Lane } from './config.ts';

/**
 * コア（src/core）とコース生成（src/course）の接続仕様。
 * 変更するときは両方の担当セッションととりまとめに知らせること（docs/00_hub_plan.md 4章）。
 */

export type RepKind = 'kanji' | 'hira' | 'kata' | 'emoji';

/** 1つのゲートの中身。一度生成したら変更しない（指示書 2章） */
export interface GateContent {
  /** ゲート番号（0始まり） */
  index: number;
  /** 出題ルールの短いラベル（例「よみは？」） */
  label: string;
  /** 問題の表示文字列 */
  question: string;
  /** 左右の選択肢の表示文字列 [左, 右] */
  choices: readonly [string, string];
  /** 正解のレーン */
  answerLane: Lane;
  /** 統計・結果画面・背景用の情報（判定には使わない） */
  meta: GateMeta;
}

export interface GateMeta {
  rule: string; // 'match' など
  genre: string; // ジャンル名（背景の切替に使う）
  questionId: string; // 正解の概念ID
  distractorId: string; // 不正解候補の概念ID
  qRep: RepKind;
  aRep: RepKind;
  /** 問題の難易度（1〜3） */
  qDiff: number;
  /** 選択肢（組み合わせ）の難易度（1〜3） */
  cDiff: number;
  /**
   * 問題の予定難易度（1〜3）。乱数列 course.plan で、問題を作らずに決まる。
   * 得点はこちらで数える（Q-41「軽い検証」、ユーザー決定 2026-12-08）。qDiff は実際に出た難易度のまま
   */
  plannedQDiff: number;
  /** 選択肢の予定難易度（1〜3）。候補が足りずに実際の cDiff が変わっても、この値は変わらない */
  plannedCDiff: number;
  /** 左右を入れ替えても同じになる組み合わせのキー */
  pairKey: string;
  /** 正解の表示文字列（結果画面用） */
  answerText: string;
  /** フォールバックを使った場合の内容（なければ空） */
  fallback: readonly string[];
}

/** コアがゲートの中身を取り出す口。get(i) は i の昇順で呼ばれるとは限らないが、生成は番号順で決定的 */
export interface CourseSource {
  get(index: number): GateContent;
}

/** ゲート i の難易度レベル（Tempo.stateForGate の q と c）をコース生成に渡すための関数 */
export type LevelOfGate = (index: number) => { q: number; c: number };
