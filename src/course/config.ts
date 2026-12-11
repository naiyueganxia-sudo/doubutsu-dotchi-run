import type { RepKind } from '../core/types.ts';
import type { TagExprSrc } from './tagExpr.ts';

/**
 * コース設定の版。設定の項目や既定値・プリセットの中身、生成の手順を変えたら上げる。
 * 同じシード・データ版・コース設定版なら同じコースになる。
 */
export const COURSE_CONFIG_VERSION = 4;

/** 問題の表現 → 回答（左右の選択肢）の表現 */
export interface RepPair {
  q: RepKind;
  a: RepKind;
}

/**
 * 切替ポリシー（ジャンル・表現・ルールで共通、それぞれ独立した乱数列）
 * - fixed：常に options[0]
 * - segment：every 問ごとに切り替える。order = sequential（順番）/ random（重み付き抽選）
 * - each：毎問抽選（segment every=1, random と同じ）
 */
export type SwitchPolicy =
  | { mode: 'fixed' }
  | { mode: 'segment'; every: number; order: 'sequential' | 'random' }
  | { mode: 'each' };

export interface Switchable<T> {
  options: T[];
  /** random のときの重み（省略時は均等） */
  weights?: number[];
  policy: SwitchPolicy;
  /** random のとき直前と同じものを避ける（選択肢が2つ以上のとき） */
  avoidRepeat?: boolean;
}

/** ジャンル：正解のタグ条件と不正解候補のタグ条件は独立 */
export interface GenreDef {
  id: string;
  label: string;
  /** 正解（問題の概念）のタグ条件 */
  answer: TagExprSrc;
  /** 不正解候補のタグ条件 */
  distractor: TagExprSrc;
  /** 不正解候補が足りないときに順に試す、ゆるい条件（フォールバック） */
  relax: TagExprSrc[];
}

export interface HistoryWeight {
  /** この問数以内に出たものの重みを下げる */
  window: number;
  /** 直前に出たものの重みの倍率（0より大きい。0にしない＝禁止しない） */
  minFactor: number;
}

export interface DirectionProfile {
  label: string;
  /** independent = 独立抽選（leftRatio）/ markov = 直前から切り替える確率 switchRate */
  mode: 'independent' | 'markov';
  /** 左が正解になる確率（independent、および markov の1問目） */
  leftRatio: number;
  /** 直前と左右を入れ替える確率（markov） */
  switchRate: number;
  /** personality で抽選するときの重み */
  weight: number;
}

/**
 * 正解方向（指示書 5.2）。
 * - fixed：profile の設定で出す（既定：独立50:50）
 * - personality：シードごとに profiles から1つを抽選してコースの個性にする
 * 割合はすべて仮設定。
 */
export interface DirectionConfig {
  mode: 'fixed' | 'personality';
  profile: DirectionProfile;
  profiles: DirectionProfile[];
}

/** 不正解候補の自動難易度（どれにも当たらなければ base。当たったものの最大） */
export interface AutoChoiceDiff {
  base: number;
  /** 漢字に共通の文字がある（漢字が画面に出るときだけ） */
  sharedChar: number;
  /** 同じ部首タグ（漢字が画面に出るときだけ） */
  sameRadical: number;
  /** よみが似ている：同じ長さで1文字違い、または先頭2文字が同じ（かなが画面に出るときだけ） */
  similarReading: number;
  /** related に登録された関連概念 */
  related: number;
}

/**
 * 序盤やさしめ（Q-26 (c) の試験用、仮設定）。コース設定に付けたときだけ有効。
 * テンポのレベル（0始まり）が levels 未満のゲートは、問題・選択肢とも難易度1を狙う。
 * 問題は「難易度1の中で直近を避ける → 難易度1の中で避ける範囲を minRecent まで縮めて再出題 → それでも無ければ上の難易度」。
 * 付けないとき（既定）は従来とまったく同じ出題・同じ設定ハッシュ。levels 0 でも付ければハッシュは変わるので、無効にするときは付けない。
 */
export interface EarlyEasy {
  /** この数より小さいレベルを序盤とする（3 = レベル0〜2） */
  levels: number;
  /**
   * 序盤に難易度1の中で再出題するとき、避ける範囲をここより小さくしない。
   * 3 = 直前3ゲートと同じ問題は出さない（画面に同時に見える 現在＋gatesAhead 3 の4ゲートで重ならない）。足りなければ上の難易度へ
   */
  minRecent: number;
}

/** 序盤やさしめの仮値 */
export const EARLY_EASY_DEFAULT: EarlyEasy = { levels: 3, minRecent: 3 };

/** コース設定に序盤やさしめを付けた写しを返す（元の設定は変えない） */
export function withEarlyEasy(c: CourseConfig, early: Partial<EarlyEasy> = {}): CourseConfig {
  const out = cloneCourseConfig(c);
  out.early = { ...EARLY_EASY_DEFAULT, ...early };
  return out;
}

export interface CourseConfig {
  version: number;
  id: string;
  label: string;
  genres: Switchable<GenreDef>;
  reps: Switchable<RepPair>;
  /** 出題ルール（初期は 'match' のみ） */
  rules: Switchable<string>;
  /** 表示ラベル。キーは `${ルール}:${問題表現}>${回答表現}`、`${ルール}:*>${回答表現}`、`${ルール}` の順に探す */
  labels: Record<string, string>;
  difficulty: {
    /**
     * レベル（1始まり）ごとの、実際の難易度1..3の重み。行 = レベル、列 = 難易度。
     * レベルが行数を超えたら最後の行を使う。
     */
    question: number[][];
    choice: number[][];
  };
  distractor: {
    useManual: boolean;
    useAuto: boolean;
    /** 手動候補の抽選の重み（自動候補 = 1） */
    manualWeight: number;
    /** 手動候補は不正解候補のタグ条件を満たさなくても使う */
    manualBypassTag: boolean;
    auto: AutoChoiceDiff;
  };
  history: {
    question: HistoryWeight;
    distractor: HistoryWeight;
    pair: HistoryWeight;
    /**
     * 直近この問数に出た問題ID（正解の概念）は原則出さない。
     * 候補がなければ別の難易度で探し、それでも無いときだけ再出題を許す（禁止はしない）。
     * 画面に同時に見えるゲート数（view.gatesAhead）＋1 以上が目安。0 で無効。
     */
    avoidRecentQuestions: number;
    /**
     * 直近 avoidRecentQuestions ゲートの問題か不正解に出た概念を、問題・不正解に選ぶときの重みの倍率（0より大きく1以下、1で無効）。
     * 同じ概念が「さっきの問題の答え」として別ゲートの選択肢に出るのを減らす（禁止はしない）。
     */
    recentConceptFactor: number;
  };
  direction: DirectionConfig;
  validation: {
    /** 問題の文字列が複数の意味を指す場合（例「かき」）は、正解が1つでも出さない */
    rejectAmbiguousQuestion: boolean;
  };
  /** 序盤やさしめ（省略時は無効）。EarlyEasy を参照 */
  early?: EarlyEasy;
  fallback: {
    /** 不正解候補が見つからないとき、別の問題を抽選し直す最大回数 */
    maxQuestionRedraws: number;
    /** 難易度を下げても候補がないとき、上の難易度も許す（タグ条件を緩める前に試す） */
    allowHigherChoiceDiff: boolean;
  };
}

/** 正解方向のプロファイル（仮設定） */
export const DIRECTION_PROFILES = {
  even: { label: '独立50:50', mode: 'independent', leftRatio: 0.5, switchRate: 0.5, weight: 50 },
  leftLean: { label: '左寄り', mode: 'independent', leftRatio: 0.62, switchRate: 0.5, weight: 12 },
  rightLean: { label: '右寄り', mode: 'independent', leftRatio: 0.38, switchRate: 0.5, weight: 12 },
  switchy: { label: '切替多め', mode: 'markov', leftRatio: 0.5, switchRate: 0.68, weight: 13 },
  sticky: { label: '切替少なめ', mode: 'markov', leftRatio: 0.5, switchRate: 0.32, weight: 13 },
} as const satisfies Record<string, DirectionProfile>;

export type DirectionProfileId = keyof typeof DIRECTION_PROFILES;

export function directionProfile(id: DirectionProfileId): DirectionProfile {
  return { ...DIRECTION_PROFILES[id] };
}

export function defaultDirection(): DirectionConfig {
  return {
    mode: 'fixed',
    profile: directionProfile('even'),
    profiles: (Object.keys(DIRECTION_PROFILES) as DirectionProfileId[]).map(directionProfile),
  };
}

/** ラベルの既定（短く、ルールが伝わるもの） */
export const DEFAULT_LABELS: Record<string, string> = {
  'match:emoji>hira': 'なまえは？',
  'match:emoji>kata': 'なまえは？',
  'match:*>hira': 'よみは？',
  'match:*>kata': 'よみは？',
  'match:*>kanji': '漢字は？',
  'match:*>emoji': 'どれ？',
  match: 'どれ？',
};

export function cloneCourseConfig(c: CourseConfig): CourseConfig {
  return JSON.parse(JSON.stringify(c)) as CourseConfig;
}
