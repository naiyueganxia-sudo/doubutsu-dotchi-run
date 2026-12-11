import {
  COURSE_CONFIG_VERSION,
  cloneCourseConfig,
  defaultDirection,
  type CourseConfig,
  type GenreDef,
  type RepPair,
} from './config.ts';

/**
 * ジャンルの部品。正解の条件と不正解候補の条件は独立に書く。
 * relax は不正解候補が足りないときに順に試す、ゆるい条件。
 */
export const GENRES = {
  ikimono: { id: 'ikimono', label: 'いきもの', answer: 'いきもの', distractor: 'いきもの', relax: ['*'] },
  tabemono: { id: 'tabemono', label: 'たべもの', answer: 'たべもの OR 食材', distractor: 'たべもの OR 食材', relax: ['*'] },
  mammal: { id: 'mammal', label: 'けもの', answer: '哺乳類', distractor: '哺乳類', relax: ['いきもの', '*'] },
  bird: { id: 'bird', label: 'とり', answer: '鳥類', distractor: '鳥類', relax: ['いきもの', '*'] },
  fish: { id: 'fish', label: 'さかな', answer: '魚類', distractor: '魚類', relax: ['魚類 OR 海の生き物', 'いきもの', '*'] },
  seaCreature: {
    id: 'seaCreature',
    label: '海の生き物',
    answer: '海の生き物',
    distractor: '海の生き物',
    relax: ['海の生き物 OR 魚類', 'いきもの', '*'],
  },
  bug: { id: 'bug', label: 'むし', answer: '虫', distractor: '虫', relax: ['いきもの', '*'] },
  reptile: {
    id: 'reptile',
    label: 'は虫類・両生類',
    answer: 'は虫類・両生類',
    distractor: 'は虫類・両生類',
    relax: ['いきもの', '*'],
  },
  uohen: {
    id: 'uohen',
    label: '魚へん',
    answer: '部首:魚',
    distractor: '部首:魚',
    relax: ['部首:魚 OR 魚類 OR 海の生き物', '*'],
  },
  umi: { id: 'umi', label: '海', answer: '海', distractor: '海', relax: ['魚類 OR 海の生き物', '*'] },
  fruit: { id: 'fruit', label: 'くだもの', answer: '果物', distractor: '果物', relax: ['たべもの', '*'] },
  veg: { id: 'veg', label: 'やさい', answer: '野菜', distractor: '野菜', relax: ['たべもの', '*'] },
  // DATA_VERSION 3 で追加した大分類（ミックス用）
  mawari: { id: 'mawari', label: 'みのまわり', answer: 'みのまわり', distractor: 'みのまわり', relax: ['*'] },
  shizen: { id: 'shizen', label: 'しぜん', answer: 'しぜん', distractor: 'しぜん', relax: ['*'] },
  all: { id: 'all', label: 'ぜんぶ', answer: '*', distractor: '*', relax: [] },
} as const satisfies Record<string, GenreDef>;

export type GenreId = keyof typeof GENRES;

export function genre(id: GenreId): GenreDef {
  const g = GENRES[id];
  return { id: g.id, label: g.label, answer: g.answer, distractor: g.distractor, relax: [...g.relax] };
}

const R = {
  kanjiHira: { q: 'kanji', a: 'hira' },
  kanjiKata: { q: 'kanji', a: 'kata' },
  hiraKanji: { q: 'hira', a: 'kanji' },
  emojiKanji: { q: 'emoji', a: 'kanji' },
  kanjiEmoji: { q: 'kanji', a: 'emoji' },
  emojiHira: { q: 'emoji', a: 'hira' },
} as const satisfies Record<string, RepPair>;

function rep(k: keyof typeof R): RepPair {
  return { ...R[k] };
}

/** すべてのプリセットの土台（値はすべて仮設定） */
function base(id: string, label: string): CourseConfig {
  return {
    version: COURSE_CONFIG_VERSION,
    id,
    label,
    genres: { options: [genre('ikimono')], policy: { mode: 'fixed' } },
    reps: { options: [rep('kanjiHira')], policy: { mode: 'fixed' } },
    rules: { options: ['match'], policy: { mode: 'fixed' } },
    labels: {},
    difficulty: {
      // 行 = レベル1,2,3…、列 = 難易度1,2,3 の重み（仮）
      question: [
        [70, 25, 5],
        [35, 45, 20],
        [20, 35, 45],
      ],
      choice: [
        [60, 30, 10],
        [30, 45, 25],
        [15, 35, 50],
      ],
    },
    distractor: {
      useManual: true,
      useAuto: true,
      manualWeight: 3,
      manualBypassTag: false,
      auto: { base: 1, sharedChar: 3, sameRadical: 2, similarReading: 2, related: 2 },
    },
    history: {
      question: { window: 30, minFactor: 0.05 },
      distractor: { window: 8, minFactor: 0.3 },
      pair: { window: 60, minFactor: 0.05 },
      // 仮：画面の gatesAhead 3 ＋ 1 ＋ 余裕 1
      avoidRecentQuestions: 5,
      recentConceptFactor: 0.05,
    },
    direction: defaultDirection(),
    validation: { rejectAmbiguousQuestion: true },
    fallback: { maxQuestionRedraws: 8, allowHigherChoiceDiff: true },
  };
}

export type CoursePresetId = 'ikimonoYomi' | 'sakanaUmi' | 'tabemono' | 'emojiKanji' | 'mix' | 'omakase';

function build(id: CoursePresetId): CourseConfig {
  switch (id) {
    case 'ikimonoYomi': {
      const c = base(id, 'いきもの漢字 → よみ');
      c.genres = {
        options: [genre('mammal'), genre('bird'), genre('fish'), genre('seaCreature'), genre('bug'), genre('reptile')],
        policy: { mode: 'segment', every: 10, order: 'random' },
        avoidRepeat: true,
      };
      return c;
    }
    case 'sakanaUmi': {
      const c = base(id, '魚へん・海');
      c.genres = { options: [genre('uohen'), genre('umi')], policy: { mode: 'segment', every: 10, order: 'sequential' } };
      return c;
    }
    case 'tabemono': {
      const c = base(id, 'たべもの');
      c.genres = {
        options: [genre('fruit'), genre('veg'), genre('tabemono')],
        policy: { mode: 'segment', every: 10, order: 'random' },
        avoidRepeat: true,
      };
      c.reps = {
        options: [rep('kanjiHira'), rep('hiraKanji')],
        weights: [3, 1],
        policy: { mode: 'segment', every: 5, order: 'random' },
      };
      return c;
    }
    case 'emojiKanji': {
      const c = base(id, '絵文字 → 漢字');
      c.genres = { options: [genre('ikimono'), genre('tabemono')], policy: { mode: 'segment', every: 10, order: 'sequential' } };
      c.reps = { options: [rep('emojiKanji')], policy: { mode: 'fixed' } };
      return c;
    }
    case 'mix': {
      const c = base(id, 'ミックス');
      // 重み・avoidRepeat は仮値（COURSE_CONFIG_VERSION 3）：いきもの4・たべもの2・みのまわり2・しぜん1、同じジャンルを続けない
      c.genres = {
        options: [genre('ikimono'), genre('tabemono'), genre('mawari'), genre('shizen')],
        weights: [4, 2, 2, 1],
        policy: { mode: 'segment', every: 10, order: 'random' },
        avoidRepeat: true,
      };
      c.reps = {
        options: [rep('kanjiHira'), rep('emojiKanji'), rep('hiraKanji'), rep('kanjiEmoji'), rep('kanjiKata'), rep('emojiHira')],
        weights: [4, 2, 2, 1, 1, 1],
        policy: { mode: 'segment', every: 5, order: 'random' },
        avoidRepeat: true,
      };
      return c;
    }
    case 'omakase': {
      const c = base(id, 'おまかせ');
      c.genres = {
        options: [
          genre('mammal'),
          genre('bird'),
          genre('fish'),
          genre('seaCreature'),
          genre('bug'),
          genre('reptile'),
          genre('uohen'),
          genre('fruit'),
          genre('veg'),
        ],
        policy: { mode: 'segment', every: 10, order: 'random' },
        avoidRepeat: true,
      };
      // 絵文字はジャンルを細かく分けると数が足りないので、おまかせでは使わない
      c.reps = {
        options: [rep('kanjiHira'), rep('hiraKanji')],
        weights: [3, 1],
        policy: { mode: 'segment', every: 10, order: 'random' },
      };
      c.direction = { ...defaultDirection(), mode: 'personality' };
      return c;
    }
  }
}

export const COURSE_PRESET_ORDER: readonly CoursePresetId[] = ['ikimonoYomi', 'sakanaUmi', 'tabemono', 'emojiKanji', 'mix', 'omakase'];

/** プリセットのコース設定（毎回新しいコピーを返すので、書き換えてよい） */
export function coursePreset(id: CoursePresetId): CourseConfig {
  return cloneCourseConfig(build(id));
}

/** 一覧表示用 */
export const COURSE_PRESETS: Readonly<Record<CoursePresetId, { label: string }>> = Object.fromEntries(
  COURSE_PRESET_ORDER.map((id) => [id, { label: build(id).label }]),
) as Record<CoursePresetId, { label: string }>;

/** 既定のコース（暫定：いきもの漢字 → よみ） */
export function defaultCourseConfig(): CourseConfig {
  return coursePreset('ikimonoYomi');
}
