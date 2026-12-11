import { cloneConfig, type GameConfig } from '../core/config.ts';
import { withEarlyEasy, type CourseConfig, type EarlyEasy } from '../course/index.ts';

/**
 * 試遊パターン（Q-26 のバランス案を人間の試遊で比べるための切替）。既定（①）は何も変えない。
 * 通常プレイ・開発者設定のどちらにも上書きで効く（開発者画面のバリアの値より優先）。
 * 自己ベストはパターンごとに分かれる（通常はキーに `-pt-<id>`、開発者設定は設定ハッシュに入る）。
 */

export type PlaytestId = 'default' | 'barrier5' | 'earlyEasy' | 'barrier5EarlyEasy';

export interface PlaytestPattern {
  id: PlaytestId;
  /** 丸数字（結果画面・感想を聞くときの呼び名） */
  no: string;
  label: string;
  note: string;
  /** バリアの上書き（なければ設定のまま） */
  barrier: { initial: number; max: number } | null;
  /** 序盤やさしめ（コース設定の early）を付ける */
  earlyEasy: boolean;
}

/** 序盤やさしめ（course.early）を試遊パターンで使えるか（コース生成担当の実装済み、2026-11-29） */
export const EARLY_EASY_READY = true;

export const PLAYTEST_PATTERNS: readonly PlaytestPattern[] = [
  { id: 'default', no: '①', label: '既定', note: 'バリア3/3', barrier: null, earlyEasy: false },
  { id: 'barrier5', no: '②', label: 'バリア5/5', note: 'Q-26 (b)', barrier: { initial: 5, max: 5 }, earlyEasy: false },
  { id: 'earlyEasy', no: '③', label: '序盤やさしめ', note: 'Q-26 (c)', barrier: null, earlyEasy: true },
  { id: 'barrier5EarlyEasy', no: '④', label: 'バリア5/5＋序盤やさしめ', note: 'Q-26 (b)+(c)', barrier: { initial: 5, max: 5 }, earlyEasy: true },
];

export const PLAYTEST_IDS: readonly PlaytestId[] = PLAYTEST_PATTERNS.map((p) => p.id);

export function playtestPattern(id: PlaytestId): PlaytestPattern {
  return PLAYTEST_PATTERNS.find((p) => p.id === id) ?? PLAYTEST_PATTERNS[0];
}

/** 今選べるか（序盤やさしめは準備ができるまで選べない） */
export function playtestReady(p: PlaytestPattern, earlyReady = EARLY_EASY_READY): boolean {
  return !p.earlyEasy || earlyReady;
}

/** 呼び名（例「② バリア5/5」） */
export function playtestName(id: PlaytestId): string {
  const p = playtestPattern(id);
  return `${p.no} ${p.label}`;
}

/**
 * パターンを設定に上書きした写しを返す（元の設定は変えない）。
 * 序盤やさしめは ③④ のときだけ付ける（付けないパターンの出題・設定ハッシュは従来どおり）。early 省略時は EARLY_EASY_DEFAULT。
 */
export function applyPlaytest(
  id: PlaytestId,
  cfg: GameConfig,
  courseCfg: CourseConfig,
  early?: Partial<EarlyEasy>,
): { cfg: GameConfig; courseCfg: CourseConfig } {
  const p = playtestPattern(id);
  let c = cfg;
  if (p.barrier) {
    c = cloneConfig(cfg);
    c.barrier = { ...p.barrier };
  }
  return { cfg: c, courseCfg: p.earlyEasy ? withEarlyEasy(courseCfg, early) : courseCfg };
}
