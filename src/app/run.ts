import { RULE_VERSION, TEMPO_PRESETS, cloneConfig, defaultConfig, officialConfig, OFFICIAL_COURSE_PRESET, OFFICIAL_TEMPO_PRESET, type GameConfig, type TempoPresetId } from '../core/config.ts';
import { Game, type GateStat, type GameSummary } from '../core/game.ts';
import { encodeLog, type CourseFactory } from '../core/replay.ts';
import { hashString, randomSeed } from '../core/rng.ts';
import { Tempo } from '../core/tempo.ts';
import type { GateContent } from '../core/types.ts';
import {
  COURSE_CONFIG_VERSION,
  COURSE_PRESETS,
  CourseGenerationError,
  CourseGenerator,
  checkCourseConfig,
  coursePreset,
  directionProfile,
  type CourseConfig,
  type CoursePresetId,
} from '../course/index.ts';
import { DATA_VERSION } from '../data/index.ts';
import { checkGameConfig, formatPattern } from './params.ts';
import type { PauseRecord } from './play.ts';
import { applyPlaytest, playtestName, type PlaytestId } from './playtest.ts';
import { animalName, resolveAnimal, type AnimalId } from '../render/animals.ts';
import { defaultSettings, type Settings } from './settings.ts';
import { gateSpacingName, intervalOption, type ChoicePos, type GateFrame, type IntervalId } from './spacing.ts';

/**
 * 1回のプレイの条件（設定・シード・記録区分）と、開始前の確認、記録の書き出し。DOM 非依存。
 */

export type RunCategory = 'normal' | 'dev';

export interface RunSpec {
  category: RunCategory;
  /** 同じシードでの再挑戦（自己ベストは更新しない） */
  sameSeed: boolean;
  seed: number;
  cfg: GameConfig;
  courseCfg: CourseConfig;
  tempoId: TempoPresetId | 'dev';
  coursePresetId: CoursePresetId;
  /** 試遊パターン（cfg・courseCfg には上書き済み） */
  playtest: PlaytestId;
  /** 自己ベストのキー */
  bestKey: string;
  maxFrameMs: number;
  /** そのプレイの動物（見た目だけ。出題・設定ハッシュ・自己ベストのキーには入れない）。同一プレイ中・同じコースの再挑戦では固定 */
  animal: AnimalId;
  /** おまかせで選ばれた */
  animalOmakase: boolean;
  /** 扉の見た目の距離（描画だけ。出題・設定ハッシュ・自己ベストのキーには入れない） */
  gateSpacing: number;
  /** 選択肢の板の高さの倍率（描画だけ） */
  gateHeight: number;
  /** ゲート全体の高さ（縦の範囲に対する割合。描画だけ。0 は低い扉） */
  gateTall: number;
  /** 扉の幅（レーン幅に対する割合。描画だけ） */
  gateWidth: number;
  /** 選択肢の文字の倍率（描画だけ） */
  choiceSize: number;
  /** ゲートの形（描画だけ） */
  gateFrame: GateFrame;
  /** 枠の中の壁の不透明さ（描画だけ） */
  gateWallAlpha: number;
  /** 枠の柱の太さ（描画だけ） */
  gatePost: number;
  /** 扉の不透明さ（描画だけ） */
  gateDoorAlpha: number;
  /** 選択肢の位置・選択肢が上のときのゲートの高さ（描画だけ） */
  choicePos: ChoicePos;
  gateTallTop: number;
  /** 窓の大きさ（描画だけ） */
  gateWindow: number;
  /** 時間の間隔（通常プレイだけ。cfg.tempo には上書き済み。開発者設定では使わず 'now'） */
  interval: IntervalId;
}

export const DATA_VERSION_STR = String(DATA_VERSION);

/** 開始前に作っておくゲート数（候補不足をプレイ前に見つけるため） */
export const PREFLIGHT_GATES = 60;

/** コースプリセットに開発者設定の正解方向を反映する */
export function buildCourseConfig(preset: CoursePresetId, direction: Settings['dev']['direction']): CourseConfig {
  const c = coursePreset(preset);
  if (direction === 'personality') c.direction = { ...c.direction, mode: 'personality' };
  else if (direction !== 'preset') c.direction = { ...c.direction, mode: 'fixed', profile: directionProfile(direction) };
  return c;
}

/**
 * 同じ問題を避ける範囲（history.avoidRecentQuestions）の実際に使う値。
 * 画面に見えているゲート（gatesAhead 先＋足元）の中で同じ問題が並ばないよう、max(設定の N, gatesAhead + 1) にする（Q-31）。
 */
export function effectiveRecentN(courseN: number, gatesAhead: number): number {
  return Math.max(Math.floor(courseN || 0), Math.floor(gatesAhead) + 1);
}

/**
 * コース設定を表示ゲート数に合わせる（変える必要がなければ同じオブジェクト、変えるなら写し）。記録・設定ハッシュにはこの値が入る。
 * - 同じ問題を避ける範囲 N = max(N, gatesAhead + 1)
 * - 序盤やさしめがあれば、序盤に避ける最小範囲 minRecent = max(minRecent, gatesAhead)（画面内で同じ問題が重ならないように）
 */
export function fitCourseToView(courseCfg: CourseConfig, cfg: GameConfig): CourseConfig {
  const ahead = Math.floor(cfg.view.gatesAhead);
  const n = effectiveRecentN(courseCfg.history.avoidRecentQuestions, ahead);
  const early = courseCfg.early;
  const minRecent = early ? Math.max(early.minRecent, ahead) : 0;
  const changeN = n !== courseCfg.history.avoidRecentQuestions;
  const changeEarly = early !== undefined && minRecent !== early.minRecent;
  if (!changeN && !changeEarly) return courseCfg;
  const out: CourseConfig = { ...courseCfg, history: { ...courseCfg.history, avoidRecentQuestions: n } };
  if (early) out.early = { ...early, minRecent };
  return out;
}

export function configHash(cfg: GameConfig, courseCfg: CourseConfig, extra = ''): string {
  return hashString(JSON.stringify(cfg) + '|' + JSON.stringify(courseCfg) + '|' + extra).toString(16).padStart(8, '0');
}

const VERS = `r${RULE_VERSION}-d${DATA_VERSION}-c${COURSE_CONFIG_VERSION}`;

/** 通常プレイの自己ベストのキー（ルール版・データ版・コース設定版・テンポ・コース） */
export function normalBestKey(tempo: TempoPresetId, course: CoursePresetId, playtest: PlaytestId = 'default', interval: IntervalId = 'now'): string {
  return `${VERS}-${tempo}-${course}${playtest === 'default' ? '' : `-pt-${playtest}`}${interval === 'now' ? '' : `-iv-${interval}`}`;
}

/**
 * 一般のプレイヤーが遊ぶ1つの設定（ユーザー決定 2026-12-01「一つの設定のみにしてランキング」）。
 * 通常プレイは、保存済みの選択（以前タイトルで選べたテンポ・コース・試遊パターン・時間の間隔）に関係なく必ずこれ。
 * 比較・調整は開発者画面（開発者設定で遊ぶ。記録は通常の自己ベストと別、ランキングにも載らない）で行う
 */
export const OFFICIAL: { readonly tempo: TempoPresetId; readonly coursePreset: CoursePresetId; readonly playtest: PlaytestId; readonly interval: IntervalId } = {
  // テンポ・コースはコアの値（U-29 案A：一般向けの設定は src/core/config.ts の1か所）
  tempo: OFFICIAL_TEMPO_PRESET,
  coursePreset: OFFICIAL_COURSE_PRESET,
  playtest: 'default',
  interval: 'ramp',
};

/** 通常プレイの自己ベストのキー（1つだけ） */
export const OFFICIAL_BEST_KEY = normalBestKey(OFFICIAL.tempo, OFFICIAL.coursePreset, OFFICIAL.playtest, OFFICIAL.interval);

/** ゲートの見た目（描画だけ）。通常プレイは既定の見た目（扉の距離 ×1.6・選択肢は扉の上部など）、開発者設定で遊ぶときは開発者画面の値 */
export function lookOf(s: Settings) {
  const v = s.dev.enabled ? s : defaultSettings();
  return {
    gateSpacing: v.gateSpacing,
    gateHeight: v.gateHeight,
    gateTall: v.gateTall,
    gateWidth: v.gateWidth,
    choiceSize: v.choiceSize,
    gateFrame: v.gateFrame,
    gateWindow: v.gateWindow,
    gateWallAlpha: v.gateWallAlpha,
    gatePost: v.gatePost,
    gateDoorAlpha: v.gateDoorAlpha,
    choicePos: v.choicePos,
    gateTallTop: v.gateTallTop,
  };
}

/**
 * 設定から次のプレイの条件を作る。seed を渡すと同じシードでの再挑戦。
 * visualRand は動物のおまかせ用の見た目の乱数（問題の乱数・シードとは別。既定 Math.random）
 */
export function makeSpec(s: Settings, sameSeed: number | null = null, visualRand: () => number = Math.random): RunSpec {
  const vers = VERS;
  // 試遊パターンは開発者設定で遊ぶときだけ（通常プレイは ① 既定）
  const pt = s.dev.enabled ? s.playtest : OFFICIAL.playtest;
  const look = { animal: resolveAnimal(s.animal, visualRand), animalOmakase: s.animal === 'omakase', ...lookOf(s) };
  if (s.dev.enabled) {
    const applied = applyPlaytest(pt, cloneConfig(s.dev.cfg), buildCourseConfig(s.dev.coursePreset, s.dev.direction), s.dev.early);
    const cfg = applied.cfg;
    const courseCfg = fitCourseToView(applied.courseCfg, cfg);
    const fixed = s.dev.seedFixed;
    const seed = sameSeed ?? (fixed ? s.dev.seed >>> 0 : randomSeed());
    return {
      category: 'dev',
      sameSeed: sameSeed !== null,
      seed,
      cfg,
      courseCfg,
      tempoId: 'dev',
      coursePresetId: s.dev.coursePreset,
      playtest: pt,
      bestKey: `${vers}-dev-${configHash(cfg, courseCfg, `${fixed ? `seed${s.dev.seed >>> 0}` : 'random'}|pt:${pt}`)}`,
      maxFrameMs: s.dev.app.maxFrameMs,
      interval: 'now',
      ...look,
    };
  }
  // 通常プレイ：1つの設定だけ（保存済みの s.tempo・s.coursePreset・s.playtest・s.interval は使わない）。
  // ゲーム設定はコアの officialConfig()（U-29 案A。2026-12-10。前の applyInterval('ramp', defaultConfig('standard')) と同じ値・同じハッシュ）
  const o = OFFICIAL;
  const applied = applyPlaytest(o.playtest, officialConfig(), coursePreset(o.coursePreset));
  const cfg = applied.cfg;
  return {
    category: 'normal',
    sameSeed: sameSeed !== null,
    seed: sameSeed ?? randomSeed(),
    cfg,
    courseCfg: fitCourseToView(applied.courseCfg, cfg),
    tempoId: o.tempo,
    coursePresetId: o.coursePreset,
    playtest: o.playtest,
    bestKey: OFFICIAL_BEST_KEY,
    maxFrameMs: 100,
    interval: o.interval,
    ...look,
  };
}

/**
 * 開発者設定を一般向けの設定にそろえる（ゲーム設定 officialConfig()・コース・方向は既定・試遊パターン ① 既定）。
 * B/C を同じシードで比べる試遊用（2026-12-10）。このあと開発者画面で判定方式とシードを変える。見た目の設定は変えない
 */
export function applyOfficialToDev(s: Settings): void {
  s.dev.cfg = officialConfig();
  s.dev.coursePreset = OFFICIAL.coursePreset;
  s.dev.direction = 'preset';
  s.playtest = OFFICIAL.playtest;
}

/** 同じ条件・同じシードの再挑戦用 */
export function respec(prev: RunSpec): RunSpec {
  return { ...prev, cfg: cloneConfig(prev.cfg), courseCfg: JSON.parse(JSON.stringify(prev.courseCfg)) as CourseConfig, sameSeed: true };
}

export const courseFactory =
  (courseCfg: CourseConfig): CourseFactory =>
  (seed, tempo) =>
    new CourseGenerator({ seed, course: courseCfg, levelOf: (i) => tempo.stateForGate(i) });

export type Prepared =
  | { ok: true; game: Game; course: CourseGenerator; warnings: string[] }
  | { ok: false; title: string; messages: string[] };

/** 開始前の確認：設定の点検とコースの事前生成。CourseGenerationError は画面で知らせる */
export function prepareRun(spec: RunSpec): Prepared {
  const msgs = [...checkGameConfig(spec.cfg), ...checkCourseConfig(spec.courseCfg)];
  const errors = msgs.filter((m) => m.level === 'error').map((m) => m.msg);
  const warnings = msgs.filter((m) => m.level === 'warn').map((m) => m.msg);
  if (errors.length > 0) return { ok: false, title: '設定に問題があるため開始できません', messages: errors };
  try {
    const tempo = new Tempo(spec.cfg);
    const course = new CourseGenerator({ seed: spec.seed, course: spec.courseCfg, levelOf: (i) => tempo.stateForGate(i) });
    for (let i = 0; i < PREFLIGHT_GATES; i++) course.get(i);
    const game = new Game(spec.cfg, course, tempo, { dataVersion: DATA_VERSION_STR });
    return { ok: true, game, course, warnings };
  } catch (e) {
    if (e instanceof CourseGenerationError) {
      return {
        ok: false,
        title: 'このコース設定では問題を作れませんでした',
        messages: [`ゲート ${e.index + 1} で候補が足りません：${e.message}`, ...e.trail.slice(-4)],
      };
    }
    return { ok: false, title: '開始できませんでした', messages: [String((e as Error)?.message ?? e)] };
  }
}

/** プレイ中のゲート生成失敗を知らせる文 */
export function describeCourseError(e: unknown): string[] {
  if (e instanceof CourseGenerationError) return [`ゲート ${e.index + 1} の問題を作れませんでした：${e.message}`];
  return [String((e as Error)?.message ?? e)];
}

// ---- 結果 ----

export interface MissItem {
  index: number;
  label: string;
  question: string;
  chosen: string;
  answer: string;
  moveLate: boolean;
  pairKey: string;
}

export function missList(stats: readonly GateStat[], gateOf: (i: number) => GateContent): MissItem[] {
  return stats
    .filter((s) => !s.correct)
    .map((s) => {
      const g = gateOf(s.index);
      return {
        index: s.index,
        label: s.label,
        question: g.question,
        chosen: s.choices[s.judgedLane],
        answer: g.meta.answerText || s.choices[s.answerLane],
        moveLate: s.moveLate,
        pairKey: g.meta.pairKey,
      };
    });
}

/** 正解率（%、小数1桁）。判定ゲートがなければ null */
export function accuracy(sum: GameSummary): number | null {
  if (sum.gates === 0) return null;
  return Math.round((sum.correct / sum.gates) * 1000) / 10;
}

/** 問題の間隔の組み合わせ（結果画面のバッジ・要約） */
export function spacingSummary(spec: Pick<RunSpec, 'gateSpacing' | 'interval' | 'tempoId'>): string {
  const time = spec.tempoId === 'dev' ? '開発者設定のテンポ' : intervalOption(spec.interval).label;
  return `問題の間隔：扉の距離 ${gateSpacingName(spec.gateSpacing)}・時間 ${time}`;
}

/** 設定の要約（結果画面・記録用、1行ずつ） */
export function specSummary(spec: RunSpec, course: CourseGenerator | null): string[] {
  const c = spec.cfg;
  const tempoLabel = spec.tempoId === 'dev' ? '開発者設定' : TEMPO_PRESETS[spec.tempoId].label;
  const dir = course ? course.directionProfile.label : spec.courseCfg.direction.mode === 'personality' ? '個性を抽選' : spec.courseCfg.direction.profile.label;
  return [
    `試遊パターン：${playtestName(spec.playtest)}`,
    spacingSummary(spec),
    `テンポ：${tempoLabel}（${c.tempo.initialIntervalMs}→${c.tempo.minIntervalMs}ms・${c.tempo.levelStepGates}問ごと）`,
    `コース：${COURSE_PRESETS[spec.coursePresetId].label}・正解方向 ${dir}・同じ問題を避ける ${spec.courseCfg.history.avoidRecentQuestions}ゲート`,
    `判定：${c.judge.mode}${c.judge.mode === 'B' ? ` θ${c.judge.thresholdB}` : ''}・移動 ${c.moveMs}ms`,
    `レベル上昇：${formatPattern(c.levelUpPattern)}・速度増分 ${c.speedMultStep}`,
    `バリア ${c.barrier.initial}/${c.barrier.max}・報酬 ${c.reward.initialRequired}/${c.reward.step}・換算 ${c.reward.bonusRate}`,
    `シード：${spec.seed}${spec.sameSeed ? '（同じコースで再挑戦）' : ''}`,
    `扉の形：${spec.gateTall > 0 ? `${spec.gateFrame === 'frame' ? `枠（柱 ${spec.gatePost.toFixed(3)}・壁 ${spec.gateWallAlpha.toFixed(2)}）＋` : ''}${spec.gateDoorAlpha < 1 ? `扉 ${spec.gateDoorAlpha.toFixed(2)}・` : ''}高さ ${(spec.choicePos === 'top' ? spec.gateTallTop : spec.gateTall).toFixed(2)}・選択肢${spec.choicePos === 'top' ? '上' : '下'}・窓 ${spec.gateWindow.toFixed(2)}` : '低い扉'}・幅 ${spec.gateWidth.toFixed(2)}・選択肢の板 ×${spec.gateHeight.toFixed(1)}・文字 ×${spec.choiceSize.toFixed(2)}（見た目だけ）`,
    `動物：${animalName(spec.animal)}${spec.animalOmakase ? '（おまかせ）' : ''}（見た目だけ）`,
  ];
}

export interface RunRecord {
  format: 'kanji-run/run';
  formatVersion: 1;
  ruleVersion: number;
  dataVersion: string;
  courseConfigVersion: number;
  courseSignature: string;
  category: RunCategory;
  sameSeed: boolean;
  seed: number;
  tempoId: string;
  coursePresetId: string;
  playtest: PlaytestId;
  /** そのプレイの動物（見た目だけ。再生には使わない） */
  animal: AnimalId;
  /** 扉の見た目の距離（描画だけ。再生には使わない） */
  gateSpacing: number;
  /** 選択肢の板の高さの倍率（描画だけ。再生には使わない） */
  gateHeight: number;
  /** 扉全体の高さ（描画だけ。再生には使わない） */
  gateTall: number;
  /** 扉の幅（描画だけ。再生には使わない） */
  gateWidth: number;
  /** 選択肢の文字の倍率（描画だけ。再生には使わない） */
  choiceSize: number;
  /** ゲートの形（描画だけ。再生には使わない） */
  gateFrame: GateFrame;
  /** 枠の中の壁の不透明さ・柱の太さ・扉の不透明さ（描画だけ。再生には使わない） */
  gateWallAlpha: number;
  gatePost: number;
  gateDoorAlpha: number;
  /** 選択肢の位置・選択肢が上のときのゲートの高さ（描画だけ。再生には使わない） */
  choicePos: ChoicePos;
  gateTallTop: number;
  /** 窓の大きさ（描画だけ。再生には使わない） */
  gateWindow: number;
  /** 時間の間隔（cfg.tempo に反映済み。見分け用） */
  interval: IntervalId;
  directionProfile: string;
  cfg: GameConfig;
  courseCfg: CourseConfig;
  startedAtDay: string;
  endReason: 'barrier' | 'quit' | 'error';
  presses: number;
  pauses: PauseRecord[];
  /** 操作記録（replay.ts の encodeLog 形式） */
  log: string | null;
  summary: GameSummary;
  stats: GateStat[];
}

export function makeRecord(
  spec: RunSpec,
  game: Game,
  course: CourseGenerator,
  extra: { endReason: RunRecord['endReason']; pauses: PauseRecord[]; presses: number; day: string },
): RunRecord {
  return {
    format: 'kanji-run/run',
    formatVersion: 1,
    ruleVersion: RULE_VERSION,
    dataVersion: DATA_VERSION_STR,
    courseConfigVersion: COURSE_CONFIG_VERSION,
    courseSignature: course.signature(),
    category: spec.category,
    sameSeed: spec.sameSeed,
    seed: spec.seed,
    tempoId: spec.tempoId,
    coursePresetId: spec.coursePresetId,
    playtest: spec.playtest,
    animal: spec.animal,
    gateSpacing: spec.gateSpacing,
    gateHeight: spec.gateHeight,
    gateTall: spec.gateTall,
    gateWidth: spec.gateWidth,
    choiceSize: spec.choiceSize,
    gateFrame: spec.gateFrame,
    gateWallAlpha: spec.gateWallAlpha,
    gatePost: spec.gatePost,
    gateDoorAlpha: spec.gateDoorAlpha,
    choicePos: spec.choicePos,
    gateTallTop: spec.gateTallTop,
    gateWindow: spec.gateWindow,
    interval: spec.interval,
    directionProfile: course.directionProfile.label,
    cfg: spec.cfg,
    courseCfg: spec.courseCfg,
    startedAtDay: extra.day,
    endReason: extra.endReason,
    presses: extra.presses,
    pauses: extra.pauses,
    log: encodeLog(game.inputs),
    summary: game.summary(),
    stats: game.stats,
  };
}

/** 自己ベストに数えるか（同じシードの再挑戦は数えない） */
export function countsForBest(spec: RunSpec, endReason: RunRecord['endReason']): boolean {
  return !spec.sameSeed && endReason === 'barrier';
}

/** 既定の設定から変わっている開発者設定の項目数（タイトルの表示用） */
export function devChangedCount(cfg: GameConfig): number {
  const d = defaultConfig(matchTempo(cfg) ?? 'standard');
  let n = 0;
  const walk = (a: unknown, b: unknown) => {
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      for (const k of Object.keys(a as object)) walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)?.[k]);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) n += 1;
  };
  walk(cfg, d);
  return n;
}

/** テンポの値がどれかのプリセットと一致すればその id */
export function matchTempo(cfg: GameConfig): TempoPresetId | null {
  for (const [id, p] of Object.entries(TEMPO_PRESETS)) {
    if (p.initialIntervalMs === cfg.tempo.initialIntervalMs && p.minIntervalMs === cfg.tempo.minIntervalMs && p.levelStepGates === cfg.tempo.levelStepGates) {
      return id as TempoPresetId;
    }
  }
  return null;
}
