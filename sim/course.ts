import { OFFICIAL_COURSE_PRESET } from '../src/core/config.ts';
import type { CourseFactory } from '../src/core/replay.ts';
import { RandomCourse } from '../src/core/stubCourse.ts';
import { COURSE_PRESETS, COURSE_PRESET_ORDER, CourseGenerator, coursePreset, withEarlyEasy, type CoursePresetId } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';

/**
 * sim が使うコース。
 * - 既定：本物のコース生成（src/course の CourseGenerator）のプリセット
 * - 'stub'：比較用の仮コース（src/core/stubCourse.ts の RandomCourse）
 * プレイヤーモデルは各ゲートの answerLane と meta.qDiff / cDiff（実際に出たゲートの難易度）だけを使う。
 */
export type SimCourseId = CoursePresetId | 'stub';

export const SIM_COURSE_IDS: readonly SimCourseId[] = [...COURSE_PRESET_ORDER, 'stub'];
/** 既定は一般向けのコース（core の OFFICIAL_COURSE_PRESET＝ミックス。U-29） */
export const DEFAULT_SIM_COURSE: SimCourseId = OFFICIAL_COURSE_PRESET as SimCourseId;

export function isSimCourseId(s: string): s is SimCourseId {
  return (SIM_COURSE_IDS as readonly string[]).includes(s);
}

/** 序盤やさしめで再出題を避ける直近ゲート数（コース生成担当の仮値 minRecent: 3） */
export const EARLY_MIN_RECENT = 3;

/**
 * コースの作り方。early > 0 なら「序盤やさしめ」（レベル early 未満を難易度1中心に）を付ける。
 * stub（仮コース）には序盤やさしめがないので early は無視する。
 */
export function simCourse(id: SimCourseId, early = 0): CourseFactory {
  if (id === 'stub') return (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));
  const make = () => (early > 0 ? withEarlyEasy(coursePreset(id), { levels: early, minRecent: EARLY_MIN_RECENT }) : coursePreset(id));
  // 設定はプレイごとに作り直す（生成器が設定を共有しないように）。levelOf は stateForGate をそのまま渡す（序盤やさしめは level を使う）
  return (seed, tempo) => new CourseGenerator({ seed, course: make(), levelOf: (i) => tempo.stateForGate(i) });
}

export function simCourseLabel(id: SimCourseId, early = 0): string {
  if (id === 'stub') return '仮コース stub（RandomCourse：正解方向 独立50:50、難易度はゲートのレベル q,c を上限に3割で1段やさしい。序盤やさしめなし）';
  const e = early > 0 ? `、序盤やさしめ levels=${early} minRecent=${EARLY_MIN_RECENT}` : '';
  return `コース生成プリセット ${id}「${COURSE_PRESETS[id].label}」（CourseGenerator、DATA_VERSION ${DATA_VERSION}${e}）`;
}
