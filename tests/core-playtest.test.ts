import { describe, expect, it } from 'vitest';
import { RULE_VERSION, defaultConfig, officialConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import {
  MISS_TYPES,
  PLAYTEST_FORMAT,
  PLAYTEST_VERSION,
  analyzeGame,
  isPlaytestRecord,
  parsePlaytestExport,
  summarizePlays,
  type PlaytestExport,
  type PlaytestRecord,
} from '../src/core/playtest.ts';
import { createGame, decodeLog, encodeLog, replay, type CourseFactory } from '../src/core/replay.ts';
import { FixedCourse, RandomCourse } from '../src/core/stubCourse.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/** Phase 5：試遊の記録の形と、記録（Game）からの集計 */

const randomCourse: CourseFactory = (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));

function cfgNoStop(): GameConfig {
  const c = defaultConfig('standard');
  c.recovery = { pauseMs: 0 };
  c.barrier = { initial: 9, max: 9 };
  return c;
}

describe('analyzeGame：ミスの種類', () => {
  //            0  1  2  3  4  5  6  7
  const ans: Lane[] = [1, 1, 0, 1, 1, 1, 0, 1, 1];
  function play() {
    const g = createGame({ seed: 1, cfg: cfgNoStop(), makeCourse: () => new FixedCourse(ans) });
    const T = (i: number) => g.gateTime(i);
    g.input(1, T(0) - 1000); // 0：正解
    // 1：入力なしで正解
    // 2：入力なし（レーン1のまま）→ stay
    g.input(0, T(3) - 1000); // 3：反対を選んだ → knowledge
    g.input(1, T(4) - 1200); // 4：正解へ向かってから
    g.input(0, T(4) - 600); //    戻した → waver
    g.input(1, T(5) - 10); // 5：B で届かない → late（moveLate）
    // 6：入力なし（レーン1）→ 通過直後に 6 の正解へ入れて、7 の前に切り替え → late（押し遅れ）
    g.input(0, T(6) + 100);
    g.input(1, T(6) + 500); // 7：正解
    g.advanceTo(T(8) + 1);
    return g;
  }

  it('種類ごとに分かれる', () => {
    const g = play();
    const a = analyzeGame(g);
    expect(a.perGate.map((x) => x.miss)).toEqual([null, null, 'stay', 'knowledge', 'waver', 'late', 'late', null, null]);
    expect(a.misses).toEqual({ knowledge: 1, late: 2, stay: 1, waver: 1 });
    expect(g.stats[5].moveLate).toBe(true);
    expect(g.stats[6].moveLate).toBe(false);
    expect(a.waverGates).toBe(1);
    expect(a.perGate[7].inputs).toBe(1); // 押し遅れの入力は 6 に数え、7 の入力は1つ
    expect(a.perGate[4].inputs).toBe(2);
    // 総数は Game のミス数と一致
    expect(MISS_TYPES.reduce((s, t) => s + a.misses[t], 0)).toBe(g.summary().miss);
  });

  it('切り替えなければ押し遅れにしない（次のゲートの知識のミスと区別できない）', () => {
    const g = createGame({ seed: 1, cfg: cfgNoStop(), makeCourse: () => new FixedCourse([1, 0, 1, 1]) });
    g.advanceTo(g.gateTime(0) + 1); // 0：入力なしで外す
    g.input(1, g.gateTime(0) + 100); // 0 の正解へ。1 の正解(0)とは反対。この後入力しない
    g.advanceTo(g.gateTime(2) + 1);
    const a = analyzeGame(g);
    expect(a.perGate[0].miss).toBe('stay');
    expect(a.perGate[1].miss).toBe('knowledge');
  });

  it('時間の指標：見えてから・決める・余裕', () => {
    const g = play();
    const a = analyzeGame(g);
    const T = (i: number) => g.stats[i].gateT;
    // ゲート0：見え始め0、前の通過0
    expect(a.perGate[0].firstFromVisibleMs).toBe(T(0) - 1000);
    expect(a.perGate[0].decideMs).toBe(T(0) - 1000);
    expect(a.perGate[0].marginMs).toBe(1000);
    // ゲート4：見え始め＝ゲート1の通過（視界3）、決める＝ゲート3の通過から最後の入力まで
    expect(a.perGate[4].firstFromVisibleMs).toBe(T(4) - 1200 - T(1));
    expect(a.perGate[4].lastFromVisibleMs).toBe(T(4) - 600 - T(1));
    expect(a.perGate[4].decideMs).toBe(T(4) - 600 - T(3));
    expect(a.perGate[1].decideMs).toBeNull();
    expect(a.perGate.every((x) => x.afterStop === false)).toBe(true);
  });
});

describe('analyzeGame：プレイの集計', () => {
  it('停止つき：停止の直後のゲートに印がつき、決める時間は再開から数える', () => {
    const cfg = defaultConfig('standard');
    const g = createGame({ seed: 1, cfg, makeCourse: () => new FixedCourse([1, 1, 1, 1, 1]) });
    g.advanceTo(g.gateTime(0) + 1); // 0：外す → 停止
    expect(g.stops.length).toBe(1);
    const resume = g.stops[0].end;
    g.input(1, resume + 200);
    g.advanceTo(g.gateTime(1) + 1);
    const a = analyzeGame(g);
    expect(a.perGate[1].afterStop).toBe(true);
    expect(a.perGate[1].decideMs).toBe(200);
    expect(a.stops).toBe(1);
    expect(a.stoppedMs).toBe(cfg.recovery.pauseMs);
    expect(a.runMs).toBe(a.timeMs - a.stoppedMs);
  });

  it('お手本のプレイ：Game の結果と一致し、終わったゲームでは脱落のミスがある', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const g = createGame({ seed, cfg: officialConfig(), makeCourse: randomCourse });
      playHumanLike(g, HUMANLIKES[seed % 2], seed, 30 * 60_000);
      const s = g.summary();
      const a = analyzeGame(g);
      expect(a.gates).toBe(s.gates);
      expect(a.score).toBe(s.score);
      expect(a.perGate.length).toBe(g.stats.length);
      expect(MISS_TYPES.reduce((x, t) => x + a.misses[t], 0)).toBe(s.miss);
      expect(a.correct).toBe(s.correct);
      expect(a.rewards).toEqual(s.rewards);
      expect(g.isOver()).toBe(true);
      expect(a.endMiss).not.toBeNull();
      expect(a.speedUps).toBe(g.tempo.state(s.level).speedUps);
    }
  });

  it('summarizePlays：割合と分位', () => {
    const plays = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => {
      const g = createGame({ seed, cfg: officialConfig(), makeCourse: randomCourse });
      playHumanLike(g, HUMANLIKES[0], seed, 30 * 60_000);
      return analyzeGame(g);
    });
    const s = summarizePlays(plays);
    expect(s.plays).toBe(8);
    expect(s.timeMs.p10).toBeLessThanOrEqual(s.timeMs.p50);
    expect(s.timeMs.p50).toBeLessThanOrEqual(s.timeMs.p90);
    const share = MISS_TYPES.reduce((x, t) => x + s.missShare[t], 0);
    expect(share).toBeCloseTo(1, 9);
    expect(s.bySpeed.reduce((x, b) => x + b.gates, 0)).toBe(plays.reduce((x, p) => x + p.perGate.length, 0));
    expect(s.byDiff.reduce((x, b) => x + b.gates, 0)).toBe(plays.reduce((x, p) => x + p.perGate.length, 0));
    expect(s.earlyEnd).toBe(plays.filter((p) => p.speedUps < 2).length / 8);
    expect(summarizePlays([]).plays).toBe(0);
  });
});

describe('試遊の記録の形', () => {
  function makeRecord(seed = 7): PlaytestRecord {
    const cfg = officialConfig();
    const g = createGame({ seed, cfg, makeCourse: randomCourse });
    playHumanLike(g, HUMANLIKES[0], seed, 30 * 60_000);
    const s = g.summary();
    return {
      n: 1,
      date: '2026-12-10',
      ver: { rule: RULE_VERSION, data: 3, course: 3 },
      category: 'normal',
      variant: null,
      seed,
      cfg,
      courseCfg: { preset: 'stub' },
      log: encodeLog(g.inputs)!,
      result: { score: s.score, gates: s.gates, timeMs: s.timeMs, end: 'over' },
      session: { index: 1, sinceLastEndMs: null, retry: false },
      device: { input: 'touch', frameMsMedian: 16.7, viewport: [390, 844] },
      survey: { fun: 4, readable: 5, offFeel: 1, again: null },
    };
  }

  it('JSON を通しても形が正しく、記録を再生すると同じ結果になる', () => {
    const r = JSON.parse(JSON.stringify(makeRecord())) as unknown;
    expect(isPlaytestRecord(r)).toBe(true);
    const rec = r as PlaytestRecord;
    const log = decodeLog(rec.log)!;
    const out = replay({ seed: rec.seed, cfg: rec.cfg, makeCourse: randomCourse }, log);
    expect({ score: out.score, gates: out.gates, timeMs: out.timeMs }).toEqual({ score: rec.result.score, gates: rec.result.gates, timeMs: rec.result.timeMs });
    expect(analyzeGame(out.game).gates).toBe(rec.result.gates);
  });

  it('形の崩れた記録は通さない', () => {
    const bad: ((r: Record<string, any>) => void)[] = [
      (r) => (r.date = '2026-12-10T10:00'), // 時刻は持たない
      (r) => (r.n = 0),
      (r) => (r.category = 'other'),
      (r) => (r.seed = -1),
      (r) => (r.log = 1),
      (r) => (r.result.end = 'win'),
      (r) => (r.session.index = 0),
      (r) => (r.device.input = 'pen'),
      (r) => (r.device.viewport = [1]),
      (r) => (r.survey.fun = 6),
      (r) => (r.survey.again = 2.5),
      (r) => delete r.courseCfg,
      (r) => delete r.ver,
    ];
    for (const f of bad) {
      const r = JSON.parse(JSON.stringify(makeRecord())) as Record<string, any>;
      f(r);
      expect(isPlaytestRecord(r)).toBe(false);
    }
    const r = makeRecord();
    expect(isPlaytestRecord({ ...r, survey: null })).toBe(true);
    expect(isPlaytestRecord({ ...r, variant: 'P2' })).toBe(true);
  });

  it('書き出したファイルを読む：正しい記録だけ返し、崩れた記録は数える', () => {
    const ok = makeRecord(1);
    const file: PlaytestExport = { format: PLAYTEST_FORMAT, version: PLAYTEST_VERSION, exportedAt: '2026-12-10', records: [ok, { ...ok, n: -1 }, makeRecord(2)] };
    const p = parsePlaytestExport(JSON.stringify(file));
    expect(p.error).toBeNull();
    expect(p.records.length).toBe(2);
    expect(p.skipped).toBe(1);
    expect(parsePlaytestExport('{').error).not.toBeNull();
    expect(parsePlaytestExport(JSON.stringify({ ...file, format: 'x' })).error).not.toBeNull();
    expect(parsePlaytestExport(JSON.stringify({ ...file, version: 2 })).error).not.toBeNull();
    expect(parsePlaytestExport(JSON.stringify({ ...file, records: null })).error).not.toBeNull();
  });
});
