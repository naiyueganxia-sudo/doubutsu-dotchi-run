import { describe, expect, it } from 'vitest';
import { defaultConfig, type GameConfig } from '../src/core/config.ts';
import { ghostEntry, prepareGhost, type GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog, replay, type CourseFactory } from '../src/core/replay.ts';
import { FixedCourse } from '../src/core/stubCourse.ts';
import type { CourseSource, GateContent } from '../src/core/types.ts';
import { Versus, type VersusEntry } from '../src/core/versus.ts';
import { COURSE_PRESET_ORDER, CourseGenerator, CourseSkeleton, coursePreset, type CoursePresetId } from '../src/course/index.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/**
 * Q-41「軽い検証」：得点・CPU・ゴーストは予定の難易度（plannedQDiff / plannedCDiff）で決まるので、
 * 問題を作らない骨組みのコース（CourseSkeleton）で再生・対戦・ゴーストの準備をしても、普通のコースと同じ結果になる。
 */

const LIMIT = 30 * 60_000;
const normal = (id: CoursePresetId): CourseFactory => (seed, tempo) => new CourseGenerator({ seed, course: coursePreset(id), levelOf: (i) => tempo.stateForGate(i) });
const skeleton = (id: CoursePresetId): CourseFactory => (seed, tempo) => new CourseSkeleton({ seed, course: coursePreset(id), levelOf: (i) => tempo.stateForGate(i) });
const VER = { rule: 3, data: 3, course: 4 };

/** 普通のコースで合成プレイヤーが遊んだ記録（迷い・停止つき。正誤は実際に出た難易度で決まる） */
function play(id: CoursePresetId, seed: number, who: number, cfg: GameConfig) {
  const g = createGame({ seed, cfg, makeCourse: normal(id) });
  playHumanLike(g, HUMANLIKES[who], seed, LIMIT);
  return g;
}

describe('骨組みのコースでも同じ結果（Q-41）', () => {
  it('ソロの再生：全プリセットで、得点・ゲート数・時刻・各ゲートの得点が普通のコースと一致する', () => {
    const cfg = defaultConfig('standard');
    let differ = 0;
    let gates = 0;
    for (const id of COURSE_PRESET_ORDER) {
      for (const [seed, who] of [
        [11, 0],
        [12, 1],
      ] as const) {
        const g = play(id, seed, who, cfg);
        const a = replay({ seed, cfg, makeCourse: normal(id) }, g.inputs, LIMIT);
        const b = replay({ seed, cfg, makeCourse: skeleton(id) }, g.inputs, LIMIT);
        expect(b.score, `${id} ${seed}`).toBe(g.score);
        expect({ ...b, game: null }).toEqual({ ...a, game: null });
        expect(b.game.stats.map((s) => [s.points, s.correct, s.gateT, s.plannedQDiff, s.plannedCDiff, s.answerLane])).toEqual(
          a.game.stats.map((s) => [s.points, s.correct, s.gateT, s.plannedQDiff, s.plannedCDiff, s.answerLane]),
        );
        // 予定と実際が違うゲートが実際にある（この試験が意味を持つ）
        for (const s of a.game.stats) {
          gates += 1;
          if (s.qDiff !== s.plannedQDiff || s.cDiff !== s.plannedCDiff) differ += 1;
        }
      }
    }
    expect(gates).toBeGreaterThan(200);
    expect(differ).toBeGreaterThan(0);
  }, 60_000);

  it('得点は予定の難易度で数える（実際の難易度が違っても点は同じ）', () => {
    const cfg = defaultConfig('standard');
    cfg.leadInGates = 1;
    const base = new FixedCourse([1], () => ({ q: 3, c: 3 }));
    /** 予定は3・3、実際は1・1 のゲート */
    const easyActual: CourseSource = {
      get(i: number): GateContent {
        const g = base.get(i);
        return { ...g, meta: { ...g.meta, qDiff: 1, cDiff: 1 } };
      },
    };
    const gA = createGame({ seed: 1, cfg, makeCourse: () => base });
    const gB = createGame({ seed: 1, cfg, makeCourse: () => easyActual });
    for (const g of [gA, gB]) {
      g.input(1, 0);
      g.advanceTo(g.gateTime(5));
    }
    expect(gB.score).toBe(gA.score);
    expect(gA.stats[0].points).toBe(gA.pointsFor(base.get(0), gA.tempo.stateForGate(0)));
    expect(gB.stats[0].qDiff).toBe(1);
    expect(gB.stats[0].plannedQDiff).toBe(3);
  });

  it('対戦（CPU・ゴースト）：骨組みのコースでも、順位・全員の結果・入力が同じ', () => {
    const cfg = defaultConfig('standard');
    for (const id of ['ikimonoYomi', 'mix'] as CoursePresetId[]) {
      const rec = (seed: number, who: number): GhostRecord => {
        const g = play(id, seed, who, cfg);
        const s = g.summary();
        return { id: seed, rank: 1, animal: 'cat', score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { ...VER } };
      };
      const r1 = rec(21, 0);
      const r2 = rec(22, 1);
      const run = (mc: CourseFactory) => {
        const ctx = { cfg, makeCourse: mc, ver: VER };
        const players: VersusEntry[] = [{ kind: 'cpu', level: 'weak' }, { kind: 'cpu', level: 'normal' }, { kind: 'cpu', level: 'strong' }, ghostEntry(prepareGhost(r1, ctx)), ghostEntry(prepareGhost(r2, ctx))];
        const v = new Versus({ seed: 7, cfg, makeCourse: mc, players });
        v.advanceTo(LIMIT);
        return v;
      };
      const a = run(normal(id));
      const b = run(skeleton(id));
      expect(a.players.map((p) => p.bot)).toEqual(['cpu', 'cpu', 'cpu', 'ghost-mimic', 'ghost-mimic']);
      expect(b.players).toEqual(a.players);
      expect(b.standings()).toEqual(a.standings());
      expect(b.summaries()).toEqual(a.summaries());
      for (const p of a.players) expect(b.seatInputs(p.id)).toEqual(a.seatInputs(p.id));
    }
  }, 60_000);

  it('ゴーストの準備：骨組みのコースで準備しても、照合・方式・傾向が普通のコースと同じ（ジャンルは使わない）', () => {
    const cfg = defaultConfig('standard');
    for (const id of ['ikimonoYomi', 'tabemono'] as CoursePresetId[]) {
      for (const [seed, who] of [
        [31, 0],
        [32, 1],
      ] as const) {
        const g = play(id, seed, who, cfg);
        const s = g.summary();
        const r: GhostRecord = { id: 1, rank: 1, animal: 'cat', score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { ...VER } };
        const a = prepareGhost(r, { cfg, makeCourse: normal(id), ver: VER });
        const b = prepareGhost(r, { cfg, makeCourse: skeleton(id), ver: VER });
        expect(a.verified).toBe(true);
        expect(b).toEqual(a);
        expect(a.profile!.version).toBe(2);
        expect(a.profile!.acc.byGenre).toEqual({});
      }
    }
  }, 60_000);
});
