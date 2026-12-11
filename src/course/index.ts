/** コース生成の公開API */
export { CourseGenerator, CourseGenerationError, COURSE_STREAMS, createCourse, drawDiff } from './generator.ts';
export type { CourseGeneratorOptions, CourseLevelOf } from './generator.ts';
export { CoursePlan, CourseSkeleton, PLAN_STREAM } from './plan.ts';
export type { CoursePlanOptions, GatePlan } from './plan.ts';
export {
  COURSE_CONFIG_VERSION,
  DEFAULT_LABELS,
  DIRECTION_PROFILES,
  EARLY_EASY_DEFAULT,
  cloneCourseConfig,
  withEarlyEasy,
  defaultDirection,
  directionProfile,
} from './config.ts';
export type {
  AutoChoiceDiff,
  CourseConfig,
  DirectionConfig,
  DirectionProfile,
  DirectionProfileId,
  EarlyEasy,
  GenreDef,
  HistoryWeight,
  RepPair,
  SwitchPolicy,
  Switchable,
} from './config.ts';
export { COURSE_PRESETS, COURSE_PRESET_ORDER, GENRES, coursePreset, defaultCourseConfig, genre } from './presets.ts';
export type { CoursePresetId, GenreId } from './presets.ts';
export { checkCourseConfig } from './checkConfig.ts';
export { DataIndex } from './dataIndex.ts';
export { MATCH_RULE, RULES, getRule } from './rules.ts';
export type { QuestionRule } from './rules.ts';
export { TagExprError, evalTagExpr, formatTagExpr, parseTagExpr, tagsInExpr, toTagExpr } from './tagExpr.ts';
export type { TagExpr, TagExprSrc } from './tagExpr.ts';
export { History, historyFactor, pairKey } from './history.ts';
export { autoChoiceDiff, choiceDiff, sharesChar, similarReading } from './choiceDiff.ts';
export { FB, fallbackKind, summarizeFallback } from './fallback.ts';
export type { FallbackKind } from './fallback.ts';
