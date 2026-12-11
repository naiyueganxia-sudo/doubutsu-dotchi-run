import { RULE_VERSION, type GameConfig } from '../core/config.ts';
import { PLAYTEST_FORMAT, PLAYTEST_VERSION, isPlaytestRecord, type PlaytestExport, type PlaytestRecord } from '../core/playtest.ts';
import { COURSE_CONFIG_VERSION } from '../course/index.ts';
import { DATA_VERSION } from '../data/index.ts';
import type { PlaytestLogSettings } from './settings.ts';

/**
 * 試遊の記録を端末に保存する（Phase 5。ユーザー決定 2026-12-10「端末に保存し、手で書き出す。サーバーへは送らない」）。
 * - ひとりで遊んだ1回（通常・開発者設定）ごとに PlaytestRecord（src/core/playtest.ts）を1つ足す。
 *   対戦は入れない（コアの型が1人のプレイの形：result.end は over/quit だけ、対戦の順位・人数の欄がない）
 * - 名前・時刻・自由記入は持たない。日付（YYYY-MM-DD）と端末内の通し番号だけ
 * - 上限（件数・文字数。設定 playtestLog の仮値）を超えたら古い記録から消す
 * - 「消す」は記録だけ消し、通し番号は続ける（前に書き出したファイルと番号が重ならないように）
 * DOM 非依存（保存先は Storage を渡す）
 */

export const PLAYTEST_LOG_KEY = 'kanji-run/playtest/v1';

interface Stored {
  /** 次の記録の通し番号 */
  next: number;
  records: PlaytestRecord[];
}

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function read(store: KV | null): Stored {
  try {
    const raw = store?.getItem(PLAYTEST_LOG_KEY);
    if (!raw) return { next: 1, records: [] };
    const v = JSON.parse(raw) as Partial<Stored>;
    const records = Array.isArray(v.records) ? v.records.filter(isPlaytestRecord) : [];
    const maxN = records.reduce((m, r) => Math.max(m, r.n), 0);
    const next = Number.isSafeInteger(v.next) && (v.next as number) > maxN ? (v.next as number) : maxN + 1;
    return { next, records };
  } catch {
    return { next: 1, records: [] };
  }
}

/** 1回のプレイから記録を作るための値（画面側が集める） */
export interface PlaytestInput {
  date: string;
  category: 'normal' | 'dev';
  variant: string | null;
  seed: number;
  cfg: GameConfig;
  courseCfg: unknown;
  log: string;
  result: PlaytestRecord['result'];
  session: PlaytestRecord['session'];
  device: PlaytestRecord['device'];
  /** 感想を聞くとき（開発者画面で ON）は、まだ答えていない形（すべて null）。聞かないときは null */
  survey?: PlaytestRecord['survey'];
}

export type PlaytestSurvey = NonNullable<PlaytestRecord['survey']>;
export type SurveyKey = keyof PlaytestSurvey;
/** 聞く項目（コアの survey の型の順）。文言は仮 */
export const SURVEY_ITEMS: readonly { key: SurveyKey; label: string; low: string; high: string }[] = [
  { key: 'fun', label: '爽快感（気持ちよかった）', low: 'ぜんぜん', high: 'とても' },
  { key: 'readable', label: '文字の読みやすさ', low: '読みにくい', high: '読みやすい' },
  { key: 'offFeel', label: '入れたのに「ずれた」と感じた', low: '感じない', high: 'よく感じた' },
  { key: 'again', label: 'もう一回やりたい', low: 'ぜんぜん', high: 'とても' },
];
export function emptySurvey(): PlaytestSurvey {
  return { fun: null, readable: null, offFeel: null, again: null };
}

/** 記録を作る（n は保存のときに付ける）。survey は感想を聞く画面がまだないので null */
export function makePlaytestRecord(n: number, x: PlaytestInput): PlaytestRecord {
  return {
    n,
    date: x.date,
    ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION },
    category: x.category,
    variant: x.variant,
    seed: x.seed >>> 0,
    cfg: JSON.parse(JSON.stringify(x.cfg)) as GameConfig,
    courseCfg: JSON.parse(JSON.stringify(x.courseCfg)) as unknown,
    log: x.log,
    result: { ...x.result },
    session: { ...x.session },
    device: { ...x.device, viewport: [x.device.viewport[0], x.device.viewport[1]] },
    survey: x.survey ? { ...x.survey } : null,
  };
}

export class PlaytestLog {
  private readonly store: KV | null;

  constructor(store: KV | null) {
    this.store = store;
  }

  list(): PlaytestRecord[] {
    return read(this.store).records;
  }

  /** 件数と保存している文字数（開発者画面の表示用） */
  info(): { count: number; chars: number; next: number } {
    const raw = this.safeGet();
    const s = read(this.store);
    return { count: s.records.length, chars: raw?.length ?? 0, next: s.next };
  }

  /**
   * 1つ足す。上限を超えたら古いものから消す。保存できなければ（容量いっぱいなど）さらに古いものを消して試し、
   * それでも入らなければ足さない。足した記録を返す（足せなければ null）
   */
  add(x: PlaytestInput, limits: PlaytestLogSettings): PlaytestRecord | null {
    const s = read(this.store);
    const rec = makePlaytestRecord(s.next, x);
    if (!isPlaytestRecord(rec)) return null;
    const records = [...s.records, rec];
    while (records.length > Math.max(1, limits.maxRecords)) records.shift();
    let text = JSON.stringify({ next: s.next + 1, records });
    while (text.length > limits.maxChars && records.length > 1) {
      records.shift();
      text = JSON.stringify({ next: s.next + 1, records });
    }
    if (text.length > limits.maxChars) return null;
    for (;;) {
      try {
        this.store?.setItem(PLAYTEST_LOG_KEY, text);
        return this.store ? rec : null;
      } catch {
        if (records.length <= 1) return null;
        records.shift();
        text = JSON.stringify({ next: s.next + 1, records });
      }
    }
  }

  /** 保存した記録の感想を書きかえる（結果画面で答えるたび）。その記録がもうなければ false */
  setSurvey(n: number, survey: PlaytestSurvey): boolean {
    const s = read(this.store);
    const r = s.records.find((x) => x.n === n);
    if (!r) return false;
    r.survey = { ...survey };
    if (!isPlaytestRecord(r)) return false;
    try {
      this.store?.setItem(PLAYTEST_LOG_KEY, JSON.stringify(s));
      return true;
    } catch {
      return false;
    }
  }

  /** 記録を消す（通し番号は続ける） */
  clear(): void {
    const s = read(this.store);
    try {
      this.store?.setItem(PLAYTEST_LOG_KEY, JSON.stringify({ next: s.next, records: [] }));
    } catch {
      this.store?.removeItem(PLAYTEST_LOG_KEY);
    }
  }

  /** 書き出すファイルの中身（PlaytestExport） */
  exportData(day: string): PlaytestExport {
    return { format: PLAYTEST_FORMAT, version: PLAYTEST_VERSION, exportedAt: day, records: this.list() };
  }

  private safeGet(): string | null {
    try {
      return this.store?.getItem(PLAYTEST_LOG_KEY) ?? null;
    } catch {
      return null;
    }
  }
}

/** 書き出すファイルの名前 */
export function playtestFileName(day: string): string {
  return `kanji-run-playtest-${day}.json`;
}

/** 端末の操作の種類（このプレイで使ったもの）から device.input を決める。何も使っていなければ fallback */
export function inputKind(used: ReadonlySet<'touch' | 'keyboard' | 'mouse'>, fallback: 'touch' | 'mouse'): PlaytestRecord['device']['input'] {
  if (used.size === 0) return fallback;
  if (used.size > 1) return 'mixed';
  return [...used][0]!;
}
