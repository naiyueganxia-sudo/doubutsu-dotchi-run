import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { officialConfig } from '../src/core/config.ts';
import { isPlaytestRecord, parsePlaytestExport } from '../src/core/playtest.ts';
import { FrameStats } from '../src/app/perf.ts';
import { PLAYTEST_LOG_KEY, PlaytestLog, SURVEY_ITEMS, emptySurvey, inputKind, makePlaytestRecord, playtestFileName, type PlaytestInput } from '../src/app/playtestLog.ts';
import { applyOfficialToDev, makeSpec } from '../src/app/run.ts';
import { defaultPlaytestLog, defaultSettings, normalizeSettings } from '../src/app/settings.ts';

/**
 * Phase 5 の画面側：U-29（公式設定をコアの officialConfig() から）と、試遊の記録（端末に保存・手で書き出す。ユーザー決定 2026-12-10）
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

class MemStore {
  map = new Map<string, string>();
  /** これを超える文字数は保存できない（容量いっぱいのまね） */
  quota = Infinity;
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (v.length > this.quota) throw new Error('QuotaExceededError');
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const spec = makeSpec(defaultSettings(), 1234);
const input = (score = 10): PlaytestInput => ({
  date: '2026-12-10',
  category: 'normal',
  variant: null,
  seed: spec.seed,
  cfg: spec.cfg,
  courseCfg: spec.courseCfg,
  log: '1a,2b,3c',
  result: { score, gates: 12, timeMs: 34567, end: 'over' },
  session: { index: 1, sinceLastEndMs: null, retry: false },
  device: { input: 'touch', frameMsMedian: 16.5, viewport: [390, 844] },
});

describe('U-29：通常プレイの設定は officialConfig()', () => {
  it('makeSpec の cfg は officialConfig() とまったく同じ（項目の順も。記録・ハッシュは変わらない）', () => {
    expect(JSON.stringify(makeSpec(defaultSettings()).cfg)).toBe(JSON.stringify(officialConfig()));
  });
  it('run.ts は officialConfig() を使い、applyInterval で組み立てない', () => {
    const r = read('src/app/run.ts');
    expect(r).toContain('applyPlaytest(o.playtest, officialConfig(), coursePreset(o.coursePreset))');
    expect(r).not.toMatch(/import \{[^}]*applyInterval/);
    expect(r).toContain('tempo: OFFICIAL_TEMPO_PRESET,');
    expect(r).toContain('coursePreset: OFFICIAL_COURSE_PRESET,');
  });
});

describe('試遊の記録（PlaytestRecord）', () => {
  it('作った記録はコアの形の確認に通る。版・日付だけ・survey は null・名前や時刻は持たない', () => {
    const r = makePlaytestRecord(1, input());
    expect(isPlaytestRecord(r)).toBe(true);
    expect(r.survey).toBeNull();
    expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Object.keys(r).sort()).toEqual(['category', 'cfg', 'courseCfg', 'date', 'device', 'log', 'n', 'result', 'seed', 'session', 'survey', 'variant', 'ver']);
    expect(JSON.stringify(r)).not.toMatch(/name|time"|T\d{2}:\d{2}/);
  });

  it('保存するたびに通し番号が増える。書き出しは PlaytestExport で、コアの parsePlaytestExport で読める', () => {
    const st = new MemStore();
    const log = new PlaytestLog(st);
    expect(log.add(input(1), defaultPlaytestLog())?.n).toBe(1);
    expect(log.add(input(2), defaultPlaytestLog())?.n).toBe(2);
    const ex = log.exportData('2026-12-11');
    expect(ex.format).toBe('kanji-run-playtest');
    expect(ex.version).toBe(1);
    expect(ex.exportedAt).toBe('2026-12-11');
    const back = parsePlaytestExport(JSON.stringify(ex));
    expect(back.error).toBeNull();
    expect(back.skipped).toBe(0);
    expect(back.records.map((r) => r.result.score)).toEqual([1, 2]);
    expect(playtestFileName('2026-12-11')).toBe('kanji-run-playtest-2026-12-11.json');
  });

  it('件数の上限を超えたら古い記録から消す', () => {
    const log = new PlaytestLog(new MemStore());
    for (let i = 1; i <= 5; i++) log.add(input(i), { maxRecords: 3, maxChars: 4_000_000, survey: false });
    expect(log.list().map((r) => r.n)).toEqual([3, 4, 5]);
  });

  it('文字数の上限・端末の容量いっぱいでも落ちず、古い記録を消して入れる', () => {
    const st = new MemStore();
    const log = new PlaytestLog(st);
    const one = JSON.stringify({ next: 2, records: [makePlaytestRecord(1, input())] }).length;
    for (let i = 1; i <= 4; i++) log.add(input(i), { maxRecords: 100, maxChars: one * 2 + 100, survey: false });
    expect(log.list().length).toBe(2);
    expect(log.list().map((r) => r.n)).toEqual([3, 4]);
    st.quota = one + 50;
    expect(log.add(input(5), { maxRecords: 100, maxChars: 4_000_000, survey: false })?.n).toBe(5);
    expect(log.list().map((r) => r.n)).toEqual([5]);
    st.quota = 10;
    expect(log.add(input(6), defaultPlaytestLog())).toBeNull();
  });

  it('消すと記録はなくなるが、通し番号は続ける。壊れた保存は空として読む', () => {
    const st = new MemStore();
    const log = new PlaytestLog(st);
    log.add(input(), defaultPlaytestLog());
    log.add(input(), defaultPlaytestLog());
    log.clear();
    expect(log.list()).toEqual([]);
    expect(log.info().next).toBe(3);
    expect(log.add(input(), defaultPlaytestLog())?.n).toBe(3);
    st.map.set(PLAYTEST_LOG_KEY, '{oops');
    expect(log.list()).toEqual([]);
    expect(new PlaytestLog(null).add(input(), defaultPlaytestLog())).toBeNull();
  });

  it('操作の種類：1種類ならそれ、2種類以上は mixed、何も使っていなければ端末から推定', () => {
    expect(inputKind(new Set(['keyboard']), 'mouse')).toBe('keyboard');
    expect(inputKind(new Set(['touch', 'keyboard']), 'mouse')).toBe('mixed');
    expect(inputKind(new Set(), 'touch')).toBe('touch');
  });

  it('frameMsMedian に使うフレーム時間の中央', () => {
    const f = new FrameStats();
    for (let i = 0; i < 60; i++) f.push(16.7);
    for (let i = 0; i < 40; i++) f.push(40);
    expect(f.summary().p50Ms).toBe(16.5);
  });

  it('保存の上限は設定（仮値）：初期 200件・200万文字。範囲に収める', () => {
    expect(defaultSettings().playtestLog).toEqual({ maxRecords: 200, maxChars: 2_000_000, survey: false });
    expect(normalizeSettings({ playtestLog: { maxRecords: 0, maxChars: 9e9 } }).playtestLog).toEqual({ maxRecords: 1, maxChars: 4_500_000, survey: false });
    expect(normalizeSettings({ playtestLog: { survey: true } }).playtestLog.survey).toBe(true);
    expect(normalizeSettings({ playtestLog: { survey: 'yes' } }).playtestLog.survey).toBe(false);
  });
});

describe('app・開発者画面のつなぎ', () => {
  const app = read('src/app/app.ts');
  const dev = read('src/ui/dev.ts');
  it('ひとりのプレイの終わりに保存（エラー・記録なしは入れない）。対戦は入れない。結果画面の「もう一度」は retry', () => {
    expect(app).toContain('const saved = this.savePlaytest(spec, record, day);');
    expect(app).toContain("if (record.endReason === 'error' || record.log === null) return null;");
    expect(app).toContain("end: record.endReason === 'barrier' ? 'over' : 'quit'");
    expect(app).toContain('onRetryNew: () => ((this.nextRetry = true), this.start(makeSpec(this.settings))),');
    expect(app).toContain('frameMsMedian: f.frames > 0 ? f.p50Ms : null');
    const vs = app.slice(app.indexOf('private finishVersus('));
    expect(vs.slice(0, 3000)).not.toContain('savePlaytest');
  });
  it('開発者画面に「試遊の記録を書き出す」「消す」と上限の欄', () => {
    for (const id of ['btn-playtest-export', 'btn-playtest-clear', 'f-playtest-max', 'f-playtest-chars']) expect(dev).toContain(`'${id}'`);
    expect(dev).toContain("'試遊の記録を書き出す'");
  });
  it('どこにも送らない（書き出しはこの端末へのダウンロードだけ）', () => {
    const src = read('src/app/playtestLog.ts');
    expect(src).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
  });
});

describe('試遊の感想（開発者画面で ON のときだけ。ユーザー決定 2026-12-10）', () => {
  it('聞く項目はコアの survey の型と同じ4つ（爽快感・読みやすさ・ずれた・もう一回）', () => {
    expect(SURVEY_ITEMS.map((x) => x.key)).toEqual(Object.keys(emptySurvey()));
    expect(Object.keys(emptySurvey()).sort()).toEqual(['again', 'fun', 'offFeel', 'readable']);
  });

  it('ON：未回答（すべて null）で保存し、答えるたびに書きかえる。答えなければ null のまま。OFF は survey が null', () => {
    const log = new PlaytestLog(new MemStore());
    const off = log.add(input(), defaultPlaytestLog());
    expect(off?.survey).toBeNull();
    const on = log.add({ ...input(), survey: emptySurvey() }, defaultPlaytestLog());
    expect(on?.survey).toEqual({ fun: null, readable: null, offFeel: null, again: null });
    expect(log.setSurvey(on!.n, { fun: 5, readable: 3, offFeel: null, again: 4 })).toBe(true);
    const got = log.list().find((r) => r.n === on!.n)!;
    expect(got.survey).toEqual({ fun: 5, readable: 3, offFeel: null, again: 4 });
    expect(isPlaytestRecord(got)).toBe(true);
    expect(log.list().find((r) => r.n === off!.n)!.survey).toBeNull();
    expect(log.setSurvey(999, emptySurvey())).toBe(false);
    expect(log.setSurvey(on!.n, { fun: 9, readable: null, offFeel: null, again: null })).toBe(false);
    expect(parsePlaytestExport(JSON.stringify(log.exportData('2026-12-10'))).skipped).toBe(0);
  });

  it('app：ON のときだけ未回答で保存して結果画面に渡す。結果画面は押すたびに保存', () => {
    const app = read('src/app/app.ts');
    const res = read('src/ui/result.ts');
    expect(app).toContain('survey: this.settings.playtestLog.survey ? emptySurvey() : null,');
    expect(app).toContain('this.playtestLog.setSurvey(saved.n, survey);');
    expect(res).toContain("p.survey ? surveyBlock((k, v) => p.survey!.onAnswer(k, v)) : null,");
    expect(res).toContain("cur[it.key] = cur[it.key] === v ? null : v;");
    expect(read('src/ui/dev.ts')).toContain("'f-playtest-survey'");
  });
});

describe('B/C を同じシードで比べる試遊のための「一般向けの設定を読み込む」', () => {
  it('開発者設定が一般向けと同じゲーム設定・コース設定になる（判定方式とシードだけ変えて比べられる）', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.dev.coursePreset = 'ikimonoYomi';
    s.dev.direction = 'personality';
    s.playtest = 'barrier5';
    applyOfficialToDev(s);
    s.dev.seedFixed = true;
    s.dev.seed = 4242;
    const normal = makeSpec(defaultSettings(), 4242);
    const b = makeSpec(s);
    expect(b.seed).toBe(4242);
    expect(JSON.stringify(b.cfg)).toBe(JSON.stringify(normal.cfg));
    expect(b.courseCfg).toEqual(normal.courseCfg);
    s.dev.cfg.judge.mode = 'C';
    const c = makeSpec(s);
    expect(c.seed).toBe(4242);
    expect(c.cfg.judge.mode).toBe('C');
    expect(c.courseCfg).toEqual(b.courseCfg);
    expect(c.bestKey).not.toBe(b.bestKey);
  });
});
