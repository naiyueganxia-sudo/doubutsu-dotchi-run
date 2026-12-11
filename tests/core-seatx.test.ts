import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/config.ts';
import { ghostEntry, prepareGhost, type GhostRecord } from '../src/core/ghost.ts';
import { xFromInputs, LaneMover } from '../src/core/lane.ts';
import { createGame, encodeLog, type CourseFactory } from '../src/core/replay.ts';
import { RandomCourse } from '../src/core/stubCourse.ts';
import { Versus, type VersusEntry } from '../src/core/versus.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/**
 * O-07b：サーバーが CPU・ゴーストの席の本当の動き（入力の列・横位置）を取り出す口
 * （Versus.seatInputs / Versus.seatX / lane.ts の xFromInputs）。
 */

const makeCourse: CourseFactory = (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));
const VER = { rule: 2, data: 3, course: 3 };
const LIMIT = 30 * 60_000;

function record(seed: number, who: number): GhostRecord {
  const g = createGame({ seed, cfg: defaultConfig('standard'), makeCourse });
  playHumanLike(g, HUMANLIKES[who], seed, LIMIT);
  const s = g.summary();
  return { id: seed, rank: 1, animal: 'cat', score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { ...VER } };
}

/** 人1・CPU 3・ゴースト（案A）2・ゴースト（案B）1 の対戦 */
function setup(seed: number) {
  const cfg = defaultConfig('standard');
  const ctx = { cfg, makeCourse, ver: VER };
  const players: VersusEntry[] = [
    { kind: 'human' },
    { kind: 'cpu', level: 'weak' },
    { kind: 'cpu', level: 'normal' },
    { kind: 'cpu', level: 'strong' },
    ghostEntry(prepareGhost(record(seed + 100, 0), ctx)),
    ghostEntry(prepareGhost(record(seed + 200, 1), ctx)),
    ghostEntry(prepareGhost(record(seed, 1), ctx)), // 同じシード → 案B
  ];
  return { seed, cfg, makeCourse, players };
}

/** 人は 700ms ごとに正解レーンへ入れるだけ（決定的） */
function drive(v: Versus, each?: (t: number) => void): void {
  let t = 0;
  while (!v.isOver() && t < LIMIT) {
    t += 50;
    v.advanceTo(t);
    if (t % 700 === 0 && v.players[0] && v.view()[0].state === 'run') {
      const g = v.ownGame(0);
      v.input(0, g.gate(g.nextGate).answerLane, t);
    }
    each?.(t);
  }
}

describe('O-07b：席の本当の動き', () => {
  it('CPU・ゴーストの席の入力の列で、ソロのゲームを作り直すと結果が対戦と一致する（本当の入力である）', () => {
    for (const seed of [5, 6]) {
      const st = setup(seed);
      const v = new Versus(st);
      expect(v.players.map((p) => p.bot)).toEqual([null, 'cpu', 'cpu', 'cpu', 'ghost-mimic', 'ghost-mimic', 'ghost-replay']);
      drive(v);
      const sums = v.summaries();
      let ghostWaver = 0;
      let cpuWaver = 0;
      for (let id = 0; id < v.players.length; id++) {
        const ins = v.seatInputs(id);
        expect(ins.length).toBeGreaterThan(0);
        const g = createGame({ seed, cfg: st.cfg, makeCourse });
        for (const p of ins) g.input(p.lane, p.t);
        const end = v.standings().find((s) => s.id === id)!.t;
        g.advanceTo(end);
        expect(g.summary().score, `席 ${id}`).toBe(sums[id].summary.score);
        expect(g.summary().gates, `席 ${id}`).toBe(sums[id].summary.gates);
        // 1つのゲートの間に2回以上動いた（迷って戻った）ゲートの数
        let waver = 0;
        for (let i = 0; i < g.nextGate; i++) {
          const a = i === 0 ? 0 : g.gateTime(i - 1);
          const b = g.gateTime(i);
          if (ins.filter((p) => p.t >= a && p.t < b).length >= 2) waver += 1;
        }
        if (v.players[id].bot === 'cpu') cpuWaver += waver;
        if (v.players[id].bot?.startsWith('ghost')) ghostWaver += waver;
      }
      // ゴーストの席（早く脱落した席は件数が少ないので、まとめて）は迷って戻る動きがある
      expect(ghostWaver).toBeGreaterThan(0);
      // 普通の CPU も迷う（Q-44 の 24、VERSUS_RULE_VERSION 5。版4までは迷わなかった）
      expect(cpuWaver).toBeGreaterThan(0);
      // 人の席は ownGame の入力と同じ
      expect(v.seatInputs(0)).toEqual(v.ownGame(0).inputs);
    }
  });

  it('途中で取り出した入力は対戦の時計までのものだけで、最後の列の先頭部分になる（まだ入れていない計画は出ない）', () => {
    const v = new Versus(setup(7));
    const snaps: { t: number; ins: { t: number; lane: number }[][] }[] = [];
    drive(v, (t) => {
      if (t % 1500 === 0) snaps.push({ t: v.now, ins: v.players.map((p) => v.seatInputs(p.id).map((x) => ({ ...x }))) });
    });
    expect(snaps.length).toBeGreaterThan(10);
    for (const s of snaps) {
      for (let id = 0; id < v.players.length; id++) {
        const now = s.ins[id];
        for (const p of now) expect(p.t).toBeLessThanOrEqual(s.t);
        expect(v.seatInputs(id).slice(0, now.length)).toEqual(now);
      }
    }
  });

  it('口を呼んでも対戦の結果は変わらない（決定性）', () => {
    const a = new Versus(setup(8));
    drive(a);
    const b = new Versus(setup(8));
    drive(b, (t) => {
      for (const p of b.players) {
        b.seatInputs(p.id);
        b.seatX(p.id, t - 10_000);
        b.seatX(p.id);
      }
    });
    expect(b.standings()).toEqual(a.standings());
    expect(b.summaries()).toEqual(a.summaries());
    for (const p of a.players) expect(b.seatInputs(p.id)).toEqual(a.seatInputs(p.id));
  });

  it('seatX は過去の時刻も正しい（10秒遅れの観戦）：各時刻で入力を順に入れたレーンの動きと同じ。ゴーストは途中の位置も出る', () => {
    const v = new Versus(setup(9));
    const cfg = v.cfg;
    const late: { id: number; t: number; x: number }[] = [];
    drive(v, (t) => {
      // 10秒前の位置を毎回取り出しておく
      if (t >= 10_000) for (const p of v.players) late.push({ id: p.id, t: t - 10_000, x: v.seatX(p.id, t - 10_000) });
    });
    // 答え合わせ：席ごとに LaneMover を時刻順に進めて比べる
    for (const p of v.players) {
      const ins = v.seatInputs(p.id);
      const end = v.standings().find((s) => s.id === p.id)!.t;
      const m = new LaneMover(cfg.initialLane, cfg.moveMs, cfg.judge.thresholdB);
      let k = 0;
      for (const q of late.filter((x) => x.id === p.id)) {
        const tt = Math.min(q.t, end);
        while (k < ins.length && ins[k].t <= tt) {
          m.input(ins[k].lane, ins[k].t);
          k++;
        }
        expect(q.x).toBe(m.xAt(tt));
      }
    }
    // ゴーストは動いている途中の位置も出る（判定レーンからの近似ではない）
    for (const id of [4, 5]) {
      const xs = late.filter((x) => x.id === id).map((x) => x.x);
      expect(xs.some((x) => x > 0 && x < 1)).toBe(true);
    }
  });

  it('終わった後は laneX と seatX が同じ。脱落した席は脱落の時刻で止まる', () => {
    const v = new Versus(setup(10));
    drive(v);
    expect(v.isOver()).toBe(true);
    for (const s of v.standings()) {
      for (const t of [0, 3000, s.t - 1, s.t, s.t + 5000]) expect(v.seatX(s.id, t)).toBe(v.laneX(0, s.id, t));
      expect(v.seatX(s.id, s.t + 99_999)).toBe(v.seatX(s.id, s.t));
    }
  });

  it('xFromInputs：入力なしは最初のレーン、t より後の入力は使わない', () => {
    const cfg = defaultConfig('standard');
    const x0 = cfg.initialLane === 1 ? 1 : 0;
    expect(xFromInputs(cfg, [], 5000)).toBe(x0);
    const other = (1 - cfg.initialLane) as 0 | 1;
    const ins = [{ t: 1000, lane: other }];
    expect(xFromInputs(cfg, ins, 999)).toBe(x0);
    expect(xFromInputs(cfg, ins, 1000 + cfg.moveMs)).toBe(other);
    const half = xFromInputs(cfg, ins, 1000 + Math.floor(cfg.moveMs / 2));
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(1);
  });

  it('ない席・有限でない時刻は例外', () => {
    const v = new Versus(setup(11));
    expect(() => v.seatInputs(99)).toThrow();
    expect(() => v.seatX(99)).toThrow();
    expect(() => v.seatX(1, NaN)).toThrow();
  });
});
