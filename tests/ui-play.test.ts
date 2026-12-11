import { describe, expect, it } from 'vitest';
import { GameClock } from '../src/app/clock.ts';
import { PlaySession } from '../src/app/play.ts';
import { courseFactory, makeRecord, makeSpec, prepareRun } from '../src/app/run.ts';
import { defaultSettings, type Settings } from '../src/app/settings.ts';
import { defaultConfig, type Lane } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import type { CourseGenerator } from '../src/course/index.ts';
import { decodeLog, replay } from '../src/core/replay.ts';
import { Rng } from '../src/core/rng.ts';

describe('GameClock', () => {
  it('整数msで進み、1フレームの上限を超えない', () => {
    const c = new GameClock(100);
    c.start(1000);
    expect(c.tick(1016.7)).toBe(16);
    expect(c.timeF).toBeCloseTo(16.7);
    expect(c.tick(2000)).toBe(116); // 983ms 止まっても 100ms だけ進む
  });

  it('一時停止中は進まず、再開時に止まっていた時間を飛ばさない', () => {
    const c = new GameClock(100);
    c.start(0);
    c.tick(50);
    c.pause();
    expect(c.tick(5000)).toBe(50);
    c.resume(5000);
    expect(c.tick(5030)).toBe(80);
  });

  it('入力時刻の換算：直前のフレームからの経過を足す（0〜上限の範囲）', () => {
    const c = new GameClock(100);
    c.start(0);
    c.tick(100);
    expect(c.timeAt(130)).toBe(130);
    expect(c.timeAt(90)).toBe(100); // フレームより前の時刻は寄せる
    expect(c.timeAt(500)).toBe(200); // 上限
    c.pause();
    expect(c.timeAt(150)).toBe(100);
  });
});

/** 実時刻つきの押下列を、指定したフレーム間隔で流したときの結果 */
function runWithFrames(presses: { lane: Lane; real: number }[], frameMs: number, seed = 7, settings?: Settings) {
  const s = settings ?? defaultSettings();
  if (!settings) s.tempo = 'short';
  const spec = makeSpec(s, seed);
  const prep = prepareRun(spec);
  if (!prep.ok) throw new Error(prep.title);
  const ps = new PlaySession(prep.game, 100);
  ps.begin(0);
  let k = 0;
  let real = 0;
  while (!prep.game.isOver() && real < 400_000) {
    const next = real + frameMs;
    // フレームの間に起きた押下は、そのフレームの処理より前に届く
    while (k < presses.length && presses[k].real <= next) {
      ps.press(presses[k].lane, presses[k].real);
      k += 1;
    }
    real = next;
    ps.frame(real);
  }
  return { game: prep.game, course: prep.course, spec, ps };
}

describe('PlaySession', () => {
  const rng = new Rng(99);
  const presses: { lane: Lane; real: number }[] = [];
  let t = 0;
  for (let i = 0; i < 400; i++) {
    t += 120 + Math.floor(rng.next() * 900);
    presses.push({ lane: (rng.next() < 0.5 ? 0 : 1) as Lane, real: t });
  }

  it('フレームレートが違っても、同じ入力なら同じ結果（60/144/30fps）', () => {
    const a = runWithFrames(presses, 1000 / 60);
    const b = runWithFrames(presses, 1000 / 144);
    const c = runWithFrames(presses, 1000 / 30);
    expect(a.game.isOver()).toBe(true);
    expect(b.game.summary()).toEqual(a.game.summary());
    expect(c.game.summary()).toEqual(a.game.summary());
    expect(b.game.stats).toEqual(a.game.stats);
    expect(c.game.inputs).toEqual(a.game.inputs);
  });

  it('記録（JSON）の操作ログとシードから replay すると同じ結果になる', () => {
    const { game, course, spec, ps } = runWithFrames(presses, 1000 / 60);
    const rec = makeRecord(spec, game, course, { endReason: 'barrier', pauses: ps.pauses, presses: ps.presses, day: '2026-11-29' });
    const json = JSON.parse(JSON.stringify(rec)) as typeof rec;
    const log = decodeLog(json.log!);
    expect(log).not.toBeNull();
    const r = replay({ seed: json.seed, cfg: json.cfg, makeCourse: courseFactory(json.courseCfg), dataVersion: json.dataVersion }, log!);
    expect(r.score).toBe(rec.summary.score);
    expect(r.gates).toBe(rec.summary.gates);
    expect(r.game.stats).toEqual(json.stats);
  });

  it('表示ゲート数を変えた開発者設定の記録も、記録の設定で replay すると同じコース・同じ結果になる', () => {
    const s = defaultSettings();
    s.dev.enabled = true;
    s.dev.cfg = defaultConfig('short');
    s.dev.cfg.view.gatesAhead = 6;
    const { game, course, spec, ps } = runWithFrames(presses, 1000 / 60, 11, s);
    expect(spec.courseCfg.history.avoidRecentQuestions).toBe(7);
    const rec = makeRecord(spec, game, course, { endReason: 'barrier', pauses: ps.pauses, presses: ps.presses, day: '2026-11-29' });
    const json = JSON.parse(JSON.stringify(rec)) as typeof rec;
    expect(json.courseCfg.history.avoidRecentQuestions).toBe(7);
    const r = replay({ seed: json.seed, cfg: json.cfg, makeCourse: courseFactory(json.courseCfg), dataVersion: json.dataVersion }, decodeLog(json.log!)!);
    expect(r.score).toBe(rec.summary.score);
    expect(r.game.stats).toEqual(json.stats);
    const replayed = courseFactory(json.courseCfg)(json.seed, new Tempo(json.cfg), json.cfg) as CourseGenerator;
    expect(replayed.signature()).toBe(rec.courseSignature);
    for (let i = 0; i < rec.summary.gates; i++) expect(replayed.get(i).question).toBe(course.get(i).question);
  });

  it('一時停止中は時刻が止まり、入力は捨てる。停止の記録が残る', () => {
    const s = defaultSettings();
    const prep = prepareRun(makeSpec(s, 1));
    if (!prep.ok) throw new Error(prep.title);
    const ps = new PlaySession(prep.game, 100);
    ps.begin(0);
    ps.frame(16);
    ps.frame(500);
    ps.pause(510, 'manual');
    const tPause = ps.clock.now;
    expect(ps.press(1, 600)).toBe(false);
    ps.frame(5000);
    expect(ps.clock.now).toBe(tPause);
    expect(prep.game.inputs.length).toBe(0);
    ps.resume(6000);
    expect(ps.pauses).toEqual([{ t: tPause, ms: 5490, reason: 'manual' }]);
    ps.press(1, 6010);
    ps.frame(6016);
    expect(prep.game.inputs).toEqual([{ t: tPause + 10, lane: 1 }]);
  });

  it('止める瞬間までの入力は反映される', () => {
    const prep = prepareRun(makeSpec(defaultSettings(), 2));
    if (!prep.ok) throw new Error(prep.title);
    const ps = new PlaySession(prep.game, 100);
    ps.begin(0);
    ps.frame(16);
    ps.press(1, 20);
    ps.pause(25, 'hidden');
    expect(prep.game.inputs).toEqual([{ t: 20, lane: 1 }]);
  });
});
