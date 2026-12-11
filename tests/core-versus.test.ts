import { describe, expect, it } from 'vitest';
import { CPU_LEVELS, defaultConfig, defaultVersusConfig, type GameConfig, type Lane, type VersusConfig } from '../src/core/config.ts';
import { CpuBrain, assignCpuLevels } from '../src/core/cpu.ts';
import { createGame, type CourseFactory } from '../src/core/replay.ts';
import { FixedCourse, RandomCourse } from '../src/core/stubCourse.ts';
import { Versus, assignAnimals, replayVersus, type Standing, type VersusEntry, type VersusEvent } from '../src/core/versus.ts';

const randomCourse: CourseFactory = (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));
const cpus = (n: number): VersusEntry[] => Array.from({ length: n }, () => ({ kind: 'cpu' as const }));

/** 最後まで（または limit まで）フレーム刻みで進め、全イベントを返す */
function runAll(v: Versus, frame: (k: number) => number, limit = 30 * 60_000): VersusEvent[] {
  const evs: VersusEvent[] = [];
  let t = 0;
  for (let k = 0; !v.isOver() && t < limit; k++) {
    t += frame(k);
    v.advanceTo(t);
    evs.push(...v.drainEvents());
  }
  return evs;
}

/** 正しい順位か（rankTie same。survivor は lead・wins のどちらでも）：勝者が上、脱落した人は 通過ゲート数 → スコア、全部同じなら同順位、その後は繰り下げ */
function checkStandings(st: Standing[]): void {
  const better = (a: Standing, b: Standing) =>
    (a.state === 'won' && b.state !== 'won') || (a.state === b.state && (a.gates > b.gates || (a.gates === b.gates && a.score > b.score)));
  for (const s of st) expect(s.rank, JSON.stringify(s)).toBe(1 + st.filter((o) => better(o, s)).length);
}

describe('対戦：再現性', () => {
  it('同じシード・同じ設定なら、フレームの刻み方を変えても同じ対戦になる（CPU 8人）', () => {
    for (const seed of [1, 2, 3]) {
      const mk = () => new Versus({ seed, cfg: defaultConfig('standard'), makeCourse: randomCourse, players: cpus(8) });
      const a = mk();
      const ea = runAll(a, () => 16);
      const b = mk();
      const eb = runAll(b, (k) => 1 + ((k * 7919) % 97));
      expect(a.isOver()).toBe(true);
      expect(eb).toEqual(ea);
      expect(b.standings()).toEqual(a.standings());
      expect(b.summaries()).toEqual(a.summaries());
      expect(b.players).toEqual(a.players);
      checkStandings(a.standings());
      // 全員の順位がつき、勝者は1人以上
      expect(a.standings().length).toBe(8);
      expect(a.winners().length).toBeGreaterThanOrEqual(1);
    }
  });

  it('シードが違えば CPU の強さの並びや対戦結果が変わる', () => {
    const sig = (seed: number) => {
      const v = new Versus({ seed, cfg: defaultConfig('standard'), makeCourse: randomCourse, players: cpus(6) });
      runAll(v, () => 50);
      return JSON.stringify([v.players.map((p) => p.level), v.standings()]);
    };
    expect(new Set([1, 2, 3, 4].map(sig)).size).toBeGreaterThan(1);
  });

  it('コースは全員同じで、CPU がいてもソロと同じコース（CPU の乱数は別の列）', () => {
    const cfg = defaultConfig('standard');
    const v = new Versus({ seed: 11, cfg, makeCourse: randomCourse, players: [{ kind: 'human' }, ...cpus(3)] });
    runAll(v, () => 40);
    const solo = createGame({ seed: 11, cfg, makeCourse: randomCourse });
    const g = v.ownGame(0);
    for (let i = 0; i < 40; i++) expect(g.gate(i)).toEqual(solo.gate(i));
  });

  it('人間の操作記録と同じシードから、対戦を再生できる（停止で時刻がずれても）', () => {
    const cfg = defaultConfig('short');
    const setup = { seed: 5, cfg, makeCourse: randomCourse, players: [{ kind: 'human' as const }, ...cpus(4)] };
    const v = new Versus(setup);
    // 人間：だいたい正解、7問に1問は外す（停止を起こす）。入力は少し遅れて届くこともある
    let t = 0;
    while (!v.isOver() && t < 600_000) {
      t += 17;
      v.advanceTo(t);
      const g = v.ownGame(0);
      if (g.isOver()) continue;
      const ans = g.gate(g.nextGate).answerLane;
      const want = (g.nextGate % 7 === 3 ? 1 - ans : ans) as Lane;
      if (g.mover.target !== want) v.input(0, want, t - (t % 5));
    }
    v.advanceTo(t + 600_000);
    expect(v.isOver()).toBe(true);
    expect(v.ownGame(0).stops.length).toBeGreaterThan(0);
    const r = replayVersus(setup, v.humanInputs(), t + 600_000);
    expect(r.standings()).toEqual(v.standings());
    expect(r.summaries()).toEqual(v.summaries());
    expect(r.ownGame(0).stats).toEqual(v.ownGame(0).stats);
  });
});

describe('対戦：順位付け', () => {
  /** テスト用：通過間隔 1000ms 一定、T = 1000 + 1000i（停止がなければ）、正解はずっと右 */
  function cfgWith(mod: (c: GameConfig) => void): GameConfig {
    const c = defaultConfig('standard');
    c.tempo = { initialIntervalMs: 1000, minIntervalMs: 500, levelStepGates: 100000 };
    c.leadInGates = 1;
    mod(c);
    return c;
  }
  const allRight: CourseFactory = () => new FixedCourse([1]);

  /** 人間 n 人。plan[p][i] = ゲート i で選ぶレーン（足りなければ正解の右） */
  function play(cfg: GameConfig, plan: Lane[][], makeCourse: CourseFactory = allRight, vmod?: (vc: VersusConfig) => void) {
    const vcfg = defaultVersusConfig();
    vmod?.(vcfg);
    const v = new Versus({ seed: 1, cfg, makeCourse, vcfg, players: plan.map(() => ({ kind: 'human' as const })) });
    const evs: VersusEvent[] = [];
    for (let t = 0; !v.isOver() && t < 100_000; t += 10) {
      v.advanceTo(t);
      plan.forEach((pl, p) => {
        const g = v.ownGame(p);
        if (g.isOver()) return;
        const want = pl[g.nextGate] ?? 1;
        if (g.mover.target !== want) v.input(p, want, t);
      });
      evs.push(...v.drainEvents());
    }
    return { v, evs };
  }

  it('同じ時刻・同じゲート・同じスコアで脱落した2人は同順位、残った1人が勝利', () => {
    const cfg = cfgWith((c) => (c.barrier = { initial: 1, max: 1 }));
    const { v, evs } = play(cfg, [[1], [0], [0]]);
    expect(v.isOver()).toBe(true);
    expect(v.endedAt).toBe(1000);
    expect(v.standings()).toEqual([
      { id: 0, rank: 1, state: 'won', t: 1000, gates: 1, score: v.summaries()[0].summary.score },
      { id: 1, rank: 2, state: 'out', t: 1000, gates: 1, score: 0 },
      { id: 2, rank: 2, state: 'out', t: 1000, gates: 1, score: 0 },
    ]);
    expect(evs.filter((e) => e.type === 'out').map((e) => e.type === 'out' && [e.player, e.rank, e.alive])).toEqual([
      [1, 2, 1],
      [2, 2, 1],
    ]);
    expect(evs[evs.length - 1]).toMatchObject({ type: 'end', t: 1000, winners: [0] });
  });

  it('全員が同時に脱落したら同時優勝もある', () => {
    const cfg = cfgWith((c) => (c.barrier = { initial: 1, max: 1 }));
    const { v } = play(cfg, [[0], [0]]);
    expect(v.winners()).toEqual([0, 1]);
    expect(v.standings().map((s) => [s.id, s.rank, s.state])).toEqual([
      [0, 1, 'out'],
      [1, 1, 'out'],
    ]);
  });

  it('同時脱落はスコアの高い方が上（停止で時刻がずれた後でも同じ時刻なら同時）', () => {
    // バリア2、停止3000ms。ゲート1だけ難しく点が高い
    const cfg = cfgWith((c) => {
      c.barrier = { initial: 2, max: 2 };
      c.recovery = { pauseMs: 3000 };
    });
    const course: CourseFactory = () => new FixedCourse([1], (i) => (i === 1 ? { q: 3, c: 3 } : { q: 1, c: 1 }));
    // A：ゲート0 正解、1 ミス(2000, 停止→5000)、2 ミス(6000) で脱落
    // B：ゲート0 ミス(1000, 停止→4000)、1 正解(5000, 高得点)、2 ミス(6000) で脱落
    // C：全部正解 → 6000 で最後の1人になり勝利
    const { v } = play(cfg, [[1, 0, 0], [0, 1, 0], [1, 1, 1]], course);
    const st = v.standings();
    expect(st.map((s) => [s.id, s.rank, s.state, s.t, s.gates])).toEqual([
      [2, 1, 'won', 6000, 6],
      [1, 2, 'out', 6000, 3],
      [0, 3, 'out', 6000, 3],
    ]);
    expect(st[1].score).toBeGreaterThan(st[2].score);
    checkStandings(st);
  });

  it('同じ時刻に別のゲートで脱落したら、先のゲートまで進んだ方が上', () => {
    // 停止500ms・必要正解数1（毎回の正解が報酬）・バリア3/3
    const cfg = cfgWith((c) => {
      c.barrier = { initial: 3, max: 3 };
      c.recovery = { pauseMs: 500 };
      c.reward = { initialRequired: 1, step: 0, bonusRate: 0.5 };
    });
    // A：0ミス 1正(回復) 2ミス 3正(回復) 4ミス 5ミス 6ミス → ゲート6（7個目）の 9000ms で脱落（停止4回）
    // B：0〜4正 5ミス 6ミス 7ミス → ゲート7（8個目）の 9000ms で脱落（停止2回）
    // C：全部正解
    const { v } = play(cfg, [
      [0, 1, 0, 1, 0, 0, 0],
      [1, 1, 1, 1, 1, 0, 0, 0],
      [1, 1, 1, 1, 1, 1, 1, 1],
    ]);
    expect(v.standings().map((s) => [s.id, s.rank, s.state, s.t, s.gates])).toEqual([
      [2, 1, 'won', 9000, 9],
      [1, 2, 'out', 9000, 8],
      [0, 3, 'out', 9000, 7],
    ]);
    expect(v.ownGame(0).stops.length).toBe(4);
    expect(v.ownGame(1).stops.length).toBe(2);
  });

  it('別の時刻の脱落でも、通過ゲート数が多い方が上（先に脱落していても）。out の見込みの順位は終了時に同じか上がる', () => {
    // 停止3000ms・バリア2/2・毎回の正解で回復
    const cfg = cfgWith((c) => {
      c.barrier = { initial: 2, max: 2 };
      c.recovery = { pauseMs: 3000 };
      c.reward = { initialRequired: 1, step: 0, bonusRate: 0.5 };
    });
    // A：0〜8正、9ミス(10000,停止→13000)、10ミス(14000) で脱落 → 11ゲート
    // B：ミスと正解をくり返す（停止3回）。0ミス(1000→4000) 1正(5000) 2ミス(6000→9000) 3正(10000) 4ミス(11000→14000) 5ミス(15000) で脱落 → 6ゲート
    // C：全部正解 → B の脱落で勝利
    const { v, evs } = play(cfg, [
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0],
      [0, 1, 0, 1, 0, 0],
      [1],
    ]);
    expect(v.standings().map((s) => [s.id, s.rank, s.state, s.t, s.gates])).toEqual([
      [2, 1, 'won', 15000, 15],
      [0, 2, 'out', 14000, 11],
      [1, 3, 'out', 15000, 6],
    ]);
    // 見込みの順位：A は脱落時に残り2人 → 3位見込み、終了で2位
    const outs = evs.filter((e): e is Extract<VersusEvent, { type: 'out' }> => e.type === 'out');
    expect(outs.map((e) => [e.player, e.rank, e.alive])).toEqual([
      [0, 3, 2],
      [1, 3, 1],
    ]);
    for (const e of outs) expect(v.standings().find((s) => s.id === e.player)!.rank).toBeLessThanOrEqual(e.rank);
    const end = evs.find((e): e is Extract<VersusEvent, { type: 'end' }> => e.type === 'end')!;
    expect(end.standings).toEqual(v.standings());
    expect(v.view()[0].rank).toBe(2);
    checkStandings(v.standings());
  });

  /** 最後の1人が、先に脱落した人より通過ゲートが少ない場面（停止3000ms・バリア2/2・毎回の正解で回復） */
  function behindSurvivor(survivor: 'wins' | 'lead', cPlan: Lane[]) {
    const cfg = cfgWith((c) => {
      c.barrier = { initial: 2, max: 2 };
      c.recovery = { pauseMs: 3000 };
      c.reward = { initialRequired: 1, step: 0, bonusRate: 0.5 };
    });
    // A：0〜9正、10ミス(11000→14000)、11ミス(15000) で脱落 → 12ゲート
    // B：0ミス(1000→4000)、1ミス(5000) で脱落 → 2ゲート
    // C：0ミス(→4000) 1正 2ミス(→9000) 3正 4ミス(→14000) 5正(15000)… → 15000 で残り1人、まだ6ゲート
    return play(
      cfg,
      [[1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0], [0, 0], cPlan],
      allRight,
      (vc) => (vc.survivor = survivor),
    );
  }

  it('最後の1人（survivor wins・暫定の既定）：脱落した人より通過ゲートが少なくても、残った時点で勝利・1位', () => {
    const { v } = behindSurvivor('wins', [0, 1, 0, 1, 0, 1]);
    expect(v.endedAt).toBe(15000);
    expect(v.standings().map((s) => [s.id, s.rank, s.state, s.gates])).toEqual([
      [2, 1, 'won', 6],
      [0, 2, 'out', 12],
      [1, 3, 'out', 2],
    ]);
    expect(v.winners()).toEqual([2]);
  });

  it('最後の1人（survivor lead）：脱落した全員より上になるまで走り続け、上になった時点で勝利', () => {
    const { v } = behindSurvivor('lead', [0, 1, 0, 1, 0, 1]);
    expect(v.isOver()).toBe(true);
    const st = v.standings();
    expect(st.map((s) => [s.id, s.rank, s.state])).toEqual([
      [2, 1, 'won'],
      [0, 2, 'out'],
      [1, 3, 'out'],
    ]);
    // A の12ゲートを越えた（または12ゲートでスコアが上回った）ところで終わる
    const w = st[0];
    const a = st[1];
    expect(w.gates > a.gates || (w.gates === a.gates && w.score > a.score)).toBe(true);
    expect(w.gates).toBeLessThanOrEqual(13);
    expect(w.t).toBeGreaterThan(15000);
    expect(v.view()[2].state).toBe('won');
  });

  it('既定は survivor lead（ユーザー決定）：設定を指定しなくても、最後の1人は前の人を越えるまで走る', () => {
    expect(defaultVersusConfig().survivor).toBe('lead');
    const cfg = cfgWith((c) => {
      c.barrier = { initial: 2, max: 2 };
      c.recovery = { pauseMs: 3000 };
      c.reward = { initialRequired: 1, step: 0, bonusRate: 0.5 };
    });
    const v = new Versus({ seed: 1, cfg, makeCourse: allRight, players: [{ kind: 'human' }, { kind: 'human' }, { kind: 'human' }] });
    const plans: Lane[][] = [[1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0], [0, 0], [0, 1, 0, 1, 0, 1]];
    for (let t = 0; !v.isOver() && t < 100_000; t += 10) {
      v.advanceTo(t);
      plans.forEach((pl, p) => {
        const g = v.ownGame(p);
        if (g.isOver()) return;
        const want = pl[g.nextGate] ?? 1;
        if (g.mover.target !== want) v.input(p, want, t);
      });
    }
    expect(v.endedAt).toBeGreaterThan(15000);
    expect(v.winners()).toEqual([2]);
  });

  it('out の見込みの順位は「N位以内」として正しい（確定した順位はいつも同じか上）。lead・wins どちらでも', () => {
    for (const survivor of ['lead', 'wins'] as const) {
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const vcfg = defaultVersusConfig();
        vcfg.survivor = survivor;
        const v = new Versus({ seed, cfg: defaultConfig('standard'), makeCourse: randomCourse, vcfg, players: cpus(8) });
        const evs = runAll(v, () => 100);
        const st = v.standings();
        for (const e of evs) if (e.type === 'out') expect(st.find((s) => s.id === e.player)!.rank).toBeLessThanOrEqual(e.rank);
        checkStandings(st);
      }
    }
  });

  it('最後の1人（survivor lead）：上になる前に脱落したら、全員をゲート数で並べて1位が勝者', () => {
    // C：…5正(15000) 6正(16000) 7ミス(17000→20000) 8ミス(21000) で脱落 → 9ゲート
    const { v } = behindSurvivor('lead', [0, 1, 0, 1, 0, 1, 1, 0, 0]);
    expect(v.endedAt).toBe(21000);
    expect(v.standings().map((s) => [s.id, s.rank, s.state, s.gates])).toEqual([
      [0, 1, 'out', 12],
      [2, 2, 'out', 9],
      [1, 3, 'out', 2],
    ]);
    expect(v.winners()).toEqual([0]);
  });

  it('ゲート数・スコアが同じで時刻が違う：rankTie same（暫定の既定）なら同順位、time ならあとまで残った方が上', () => {
    // ゲート0だけ難しく2倍の点（200点、ほかは100点）。停止3000ms・バリア2/2・毎回の正解で回復・ボーナスなし
    const cfg = cfgWith((c) => {
      c.barrier = { initial: 2, max: 2 };
      c.recovery = { pauseMs: 3000 };
      c.reward = { initialRequired: 1, step: 0, bonusRate: 0 };
    });
    const course: CourseFactory = () => new FixedCourse([1], (i) => (i === 0 ? { q: 3, c: 3 } : { q: 1, c: 1 }));
    // A：0正(200) 1ミス 2正 3ミス 4正 5ミス 6ミス → 7ゲート・400点、停止3回 → 16000 で脱落
    // B：0ミス 1正 2正 3正 4正 5ミス 6ミス → 7ゲート・400点、停止2回 → 13000 で脱落
    // C：全部正解 → A の脱落で勝利
    const plan: Lane[][] = [
      [1, 0, 1, 0, 1, 0, 0],
      [0, 1, 1, 1, 1, 0, 0],
      [1],
    ];
    const same = play(cfg, plan, course).v.standings();
    expect(same.map((s) => [s.id, s.rank, s.t, s.gates, s.score])).toEqual([
      [2, 1, 16000, 16, same[0].score],
      [0, 2, 16000, 7, 400],
      [1, 2, 13000, 7, 400],
    ]);
    const time = play(cfg, plan, course, (vc) => (vc.rankTie = 'time')).v.standings();
    expect(time.map((s) => [s.id, s.rank])).toEqual([
      [2, 1],
      [0, 2],
      [1, 3],
    ]);
  });

  it('rankTie time でも、時刻まで同じなら同順位', () => {
    const cfg = cfgWith((c) => (c.barrier = { initial: 1, max: 1 }));
    const { v } = play(cfg, [[1], [0], [0]], allRight, (vc) => (vc.rankTie = 'time'));
    expect(v.standings().map((s) => [s.id, s.rank])).toEqual([
      [0, 1],
      [1, 2],
      [2, 2],
    ]);
  });

  it('脱落した人のスコアは凍結され、勝者は勝った時刻で止まる', () => {
    const cfg = cfgWith((c) => (c.barrier = { initial: 1, max: 1 }));
    const { v } = play(cfg, [[1, 1, 1], [1, 0]]);
    const at = v.standings();
    expect(at[0]).toMatchObject({ id: 0, state: 'won', t: 2000 });
    v.advanceTo(60_000);
    expect(v.standings()).toEqual(at);
    expect(v.view(60_000)[0]).toMatchObject({ state: 'won', rank: 1, endedAt: 2000, D: 1 });
    expect(v.view(60_000)[1]).toMatchObject({ state: 'out', rank: 2, endedAt: 2000 });
  });

  it('人数の下限・上限を守る', () => {
    const cfg = defaultConfig();
    expect(() => new Versus({ seed: 1, cfg, makeCourse: randomCourse, players: cpus(1) })).toThrow(RangeError);
    expect(() => new Versus({ seed: 1, cfg, makeCourse: randomCourse, players: cpus(9) })).toThrow(RangeError);
    expect(() => new Versus({ seed: 1, cfg, makeCourse: randomCourse, players: cpus(8) })).not.toThrow();
  });
});

describe('対戦：回答方向を見せない', () => {
  it('他人のイベントにはレーン・正解レーンがなく、本人のイベントにはある', () => {
    const v = new Versus({ seed: 3, cfg: defaultConfig('short'), makeCourse: randomCourse, players: [{ kind: 'human' }, ...cpus(3)] });
    const evs = runAll(v, () => 30, 120_000);
    const own = evs.filter((e) => e.type === 'own' && e.ev.type === 'gate');
    const other = evs.filter((e): e is Extract<VersusEvent, { type: 'other' }> => e.type === 'other' && e.ev.type === 'gate');
    expect(own.length).toBeGreaterThan(0);
    expect(other.length).toBeGreaterThan(0);
    for (const e of own) expect(e.type === 'own' && 'lane' in e.ev && 'answerLane' in e.ev).toBe(true);
    for (const e of other) {
      expect('lane' in e.ev).toBe(false);
      expect('answerLane' in e.ev).toBe(false);
      expect('moveLate' in e.ev).toBe(false);
    }
    // view にはレーンがない
    for (const p of v.view()) expect(Object.keys(p)).not.toContain('x');
  });

  it('他人の横位置は、観戦（人間が全員脱落）か終了後だけ見える。CPU の Game は渡さない', () => {
    const cfg = defaultConfig('standard');
    cfg.barrier = { initial: 1, max: 1 };
    const v = new Versus({ seed: 9, cfg, makeCourse: randomCourse, players: [{ kind: 'human' }, ...cpus(7)] });
    expect(v.laneX(0, 0)).not.toBeNull();
    expect(v.laneX(0, 1)).toBeNull();
    expect(() => v.ownGame(1)).toThrow();
    // 人間は動かない → 正解が右のゲートで脱落する
    let t = 0;
    while (v.view()[0].state !== 'out' && !v.isOver()) v.advanceTo((t += 100));
    expect(v.laneX(0, 1)).not.toBeNull();
    expect(v.laneX(1, 0)).toBeNull(); // CPU 視点はない（CPU が脱落していなければ）
  });
});

describe('CPU', () => {
  it('強さは重みに比例して混ぜる（端数とならびはシードで決まる）', () => {
    const w = defaultVersusConfig().cpuMix;
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      const ls = assignCpuLevels(n, w, 42);
      expect(ls.length).toBe(n);
      for (const l of CPU_LEVELS) {
        const c = ls.filter((x) => x === l).length;
        expect(c).toBeGreaterThanOrEqual(Math.floor(n / 3));
        expect(c).toBeLessThanOrEqual(Math.ceil(n / 3));
      }
      expect(assignCpuLevels(n, w, 42)).toEqual(ls);
    }
    expect(assignCpuLevels(4, { weak: 0, normal: 1, strong: 0 }, 1)).toEqual(['normal', 'normal', 'normal', 'normal']);
  });

  it('計画はゲート番号の順で、入力はそのゲートの通過時刻より前', () => {
    const cfg = defaultConfig('short');
    const g = createGame({ seed: 4, cfg, makeCourse: randomCourse });
    const b = new CpuBrain('weak', defaultVersusConfig().cpu.weak, 4, 1);
    let inputs = 0;
    while (!g.isOver() && g.nextGate < 200) {
      const p = b.plan(g);
      const T = g.gateTime(g.nextGate);
      if (p) {
        expect(p.t).toBeLessThan(T);
        expect(p.t).toBeGreaterThanOrEqual(g.now);
        if (g.input(p.lane, p.t)) inputs++;
      }
      g.advanceTo(T);
    }
    expect(inputs).toBeGreaterThan(0);
    expect(() => b.plan(g)).not.toThrow(); // 終了後も順番どおりなら呼べる
  });
});

describe('動物の割り当て', () => {
  const pool = ['a', 'b', 'c', 'd', 'e', 'f'];

  it('希望が重ならなければ希望どおり、残りは未使用からランダムで重複なし', () => {
    const out = assignAnimals(['c', null, 'a', 'zzz'], pool, 1);
    expect(out[0]).toBe('c');
    expect(out[2]).toBe('a');
    expect(new Set(out).size).toBe(4);
    for (const x of out) expect(pool).toContain(x);
  });

  it('同じ希望は1人だけが当たり、外れた人は未使用の動物', () => {
    const seen = new Set<number>();
    for (let seed = 0; seed < 40; seed++) {
      const out = assignAnimals(['a', 'a', 'a'], pool, seed);
      expect(out.filter((x) => x === 'a').length).toBe(1);
      expect(new Set(out).size).toBe(3);
      seen.add(out.indexOf('a'));
      expect(assignAnimals(['a', 'a', 'a'], pool, seed)).toEqual(out);
    }
    expect(seen.size).toBe(3); // 当たる人はシードで変わる
  });

  it('人数が動物の種類より多ければエラー', () => {
    expect(() => assignAnimals(Array(7).fill(null), pool, 1)).toThrow(RangeError);
  });

  it('対戦の設定に候補を渡すと割り当てる（CPU は希望なし）', () => {
    const v = new Versus({ seed: 2, cfg: defaultConfig(), makeCourse: randomCourse, players: [{ kind: 'human', animal: 'b' }, ...cpus(4)], animalPool: pool });
    expect(v.players[0].animal).toBe('b');
    expect(new Set(v.players.map((p) => p.animal)).size).toBe(5);
  });
});
