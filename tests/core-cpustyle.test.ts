import { describe, expect, it } from 'vitest';
import { CPU_LEVELS, defaultVersusConfig, officialConfig, type CpuProfile } from '../src/core/config.ts';
import { CpuBrain } from '../src/core/cpu.ts';
import { createGame, type CourseFactory } from '../src/core/replay.ts';
import { Versus, replayVersus } from '../src/core/versus.ts';
import { simCourse } from '../sim/course.ts';

/**
 * Q-44 の 24（R-49、VERSUS_RULE_VERSION 5）：普通の CPU にも決める時間の分布と迷いを入れる。
 * - plain（比較用）は版4までと同じ計画
 * - human（既定）は、前のゲート（停止のあとは再開）から動くまでの時間がばらつき、waver の割合で迷う
 */
const mc: CourseFactory = simCourse('mix');

function run(level: (typeof CPU_LEVELS)[number], seed: number, style: 'human' | 'plain', profile?: Partial<CpuProfile>) {
  const cfg = officialConfig();
  const g = createGame({ seed, cfg, makeCourse: mc });
  const b = new CpuBrain(level, { ...defaultVersusConfig().cpu[level], ...profile }, seed, 1, style);
  const plans: { i: number; t: number; lane: number }[][] = [];
  while (!g.isOver() && g.nextGate < 250) {
    const i = g.nextGate;
    const ps = b.planGate(g);
    plans.push(ps.map((p) => ({ i, ...p })));
    for (const p of ps) g.input(p.lane, p.t);
    g.advanceTo(g.gateTime(g.nextGate));
  }
  return { g, plans };
}

describe('普通の CPU の動き方（cpuStyle）', () => {
  it('既定は human', () => {
    expect(defaultVersusConfig().cpuStyle).toBe('human');
  });

  it('plain は版4までの計画（plan）と同じ', () => {
    for (const lv of CPU_LEVELS) {
      for (const seed of [1, 2]) {
        const cfg = officialConfig();
        const a = createGame({ seed, cfg, makeCourse: mc });
        const b = createGame({ seed, cfg, makeCourse: mc });
        const ba = new CpuBrain(lv, defaultVersusConfig().cpu[lv], seed, 1, 'plain');
        const bb = new CpuBrain(lv, defaultVersusConfig().cpu[lv], seed, 1, 'plain');
        while (!a.isOver() && a.nextGate < 200) {
          const pa = ba.planGate(a);
          const p = bb.plan(b);
          expect(pa).toEqual(p ? [p] : []);
          for (const x of pa) {
            a.input(x.lane, x.t);
            b.input(x.lane, x.t);
          }
          a.advanceTo(a.gateTime(a.nextGate));
          b.advanceTo(b.gateTime(b.nextGate));
        }
        expect(a.summary()).toEqual(b.summary());
      }
    }
  });

  it('human：計画は時刻順・g.now 以上・ゲート通過より前。最後の入力は決めたレーン', () => {
    for (const lv of CPU_LEVELS) {
      const { g, plans } = run(lv, 3, 'human');
      for (const ps of plans) {
        for (let k = 1; k < ps.length; k++) expect(ps[k].t).toBeGreaterThan(ps[k - 1].t);
        for (const p of ps) expect(p.t).toBeLessThan(g.gateTime(p.i));
      }
    }
  });

  it('human：決める時間がばらつき、迷う割合は waver のあたり。waver 0 なら迷わない', () => {
    for (const lv of CPU_LEVELS) {
      const prof = defaultVersusConfig().cpu[lv];
      let waverGates = 0;
      let gates = 0;
      const lat: number[] = [];
      for (let seed = 4; seed < 24; seed++) {
        const { g, plans } = run(lv, seed, 'human');
        for (const ps of plans) {
          gates += 1;
          if (ps.length === 0) continue;
          if (ps.length >= 2) waverGates += 1;
          const i = ps[0].i;
          const last = g.stops.find((s) => s.index === i - 1);
          const base = last ? last.end : i === 0 ? 0 : g.gateTime(i - 1);
          lat.push(ps[ps.length - 1].t - base);
        }
      }
      const share = waverGates / gates;
      expect(share, lv).toBeGreaterThan(prof.waver * 0.4);
      expect(share, lv).toBeLessThan(prof.waver * 1.6 + 0.02);
      lat.sort((a, b) => a - b);
      const p10 = lat[Math.floor(lat.length * 0.1)];
      const p90 = lat[Math.floor(lat.length * 0.9)];
      expect(p90 - p10, lv).toBeGreaterThan(150);
      const none = run(lv, 4, 'human', { waver: 0 });
      expect(none.plans.every((ps) => ps.length <= 1)).toBe(true);
    }
  });

  it('前の版で保存した設定（決める時間・迷いの項目がない）でも、その強さの既定値で動く', () => {
    const old = { ...defaultVersusConfig().cpu.normal } as Partial<CpuProfile>;
    delete old.decideMedianMs;
    delete old.decideSigma;
    delete old.decideSpeedExp;
    delete old.waver;
    const b = new CpuBrain('normal', old as CpuProfile, 1, 1);
    expect(b.profile).toEqual(defaultVersusConfig().cpu.normal);
  });

  it('対戦（human）は同じシードなら同じ。記録から replayVersus で再現できる', () => {
    const cfg = officialConfig();
    const mk = () => new Versus({ seed: 9, cfg, makeCourse: mc, players: [{ kind: 'human' }, { kind: 'cpu' }, { kind: 'cpu' }, { kind: 'cpu' }] });
    const a = mk();
    const b = mk();
    for (let t = 0; !a.isOver() && t < 20 * 60_000; t += 33) {
      a.advanceTo(t);
      b.advanceTo(t + (t % 7));
    }
    b.advanceTo(a.endedAt ?? 20 * 60_000);
    expect(b.standings()).toEqual(a.standings());
    const r = replayVersus({ seed: 9, cfg, makeCourse: mc, players: [{ kind: 'human' }, { kind: 'cpu' }, { kind: 'cpu' }, { kind: 'cpu' }] }, [{ player: 0, inputs: a.ownGame(0).inputs }], 20 * 60_000);
    expect(r.standings()).toEqual(a.standings());
  });
});
