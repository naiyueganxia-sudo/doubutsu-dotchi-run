import { describe, expect, it } from 'vitest';
import { defaultConfig, defaultVersusConfig, type GameConfig } from '../src/core/config.ts';
import { CpuBrain } from '../src/core/cpu.ts';
import { GhostBrain, extractProfile, ghostEntry, isGhostRecord, normalizeGhostProfile, prepareGhost, type GhostContext, type GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog, type CourseFactory } from '../src/core/replay.ts';
import { RandomCourse } from '../src/core/stubCourse.ts';
import { Versus } from '../src/core/versus.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

const makeCourse: CourseFactory = (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));
const VER = { rule: 2, data: 3, course: 3 };

function ctxOf(cfg: GameConfig = defaultConfig('standard')): GhostContext {
  return { cfg, makeCourse, ver: VER };
}

/** 合成プレイヤーで遊んだ記録を作る */
function makeRecord(seed: number, who = 0, cfg: GameConfig = defaultConfig('standard')): GhostRecord {
  const g = createGame({ seed, cfg, makeCourse });
  playHumanLike(g, HUMANLIKES[who], seed, 30 * 60_000);
  const s = g.summary();
  return { id: 100 + seed, rank: 1, animal: 'cat', score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { ...VER } };
}

/** 対戦を最後まで進める */
function finish(v: Versus): Versus {
  v.advanceTo(30 * 60_000);
  return v;
}

describe('ゴースト：記録の形', () => {
  it('形の正しい記録だけ受け付け、余分なフィールドは無視する', () => {
    const r = makeRecord(1);
    expect(isGhostRecord(r)).toBe(true);
    expect(isGhostRecord({ ...r, extra: 'x' })).toBe(true);
    for (const bad of [null, 1, 'x', {}, { ...r, seed: -1 }, { ...r, seed: 2 ** 32 }, { ...r, gates: 1.5 }, { ...r, log: 3 }, { ...r, ver: { rule: 2, data: '3', course: 3 } }]) {
      expect(isGhostRecord(bad)).toBe(false);
    }
  });

  it('どんな値でも落ちずに、普通の CPU へ切り替える', () => {
    const r = makeRecord(2);
    const cases: unknown[] = [null, {}, { ...r, log: '!!!' }, { ...r, log: '' }, { ...r, score: r.score + 1 }, { ...r, gates: 0 }, { ...r, gates: 5 }, { ...r, seed: r.seed + 1 }];
    for (const c of cases) {
      const p = prepareGhost(c, ctxOf());
      expect(p.verified).toBe(false);
      expect(p.profile).toBeNull();
      expect(p.mode).toBe('cpu');
      expect(p.note.length).toBeGreaterThan(0);
      // 対戦に入れても動く
      const v = finish(new Versus({ seed: 7, cfg: defaultConfig('standard'), makeCourse, players: [ghostEntry(p), { kind: 'cpu' }] }));
      expect(v.isOver()).toBe(true);
      expect(v.players[0].bot).toBe('cpu');
    }
  });

  it('通過ゲート数で代わりの CPU の強さを選ぶ', () => {
    const r = makeRecord(3);
    const lv = (gates: number) => prepareGhost({ ...r, gates, log: '!' }, ctxOf()).fallbackLevel;
    expect(lv(10)).toBe('weak');
    expect(lv(45)).toBe('normal');
    expect(lv(80)).toBe('strong');
  });
});

describe('ゴースト：案B（そのまま再生）', () => {
  it('同じシード・同じ版・同じ設定なら記録の入力を再生し、得点・ゲート数が記録と一致する', () => {
    for (const seed of [11, 12, 13]) {
      const r = makeRecord(seed);
      const p = prepareGhost(r, ctxOf());
      expect(p.verified).toBe(true);
      expect(p.sameVersion).toBe(true);
      // 同じ記録のゴースト2人（同時に脱落するので、どちらも最後まで走る）
      const v = finish(new Versus({ seed, cfg: defaultConfig('standard'), makeCourse, players: [ghostEntry(p), ghostEntry(p)] }));
      expect(v.players.map((x) => x.bot)).toEqual(['ghost-replay', 'ghost-replay']);
      for (const { summary } of v.summaries()) {
        expect(summary.score).toBe(r.score);
        expect(summary.gates).toBe(r.gates);
      }
      expect(v.winners()).toEqual([0, 1]);
    }
  });

  it('版が違うと案Bは使わない（再生が一致すれば案A）', () => {
    const r = makeRecord(14);
    const p = prepareGhost({ ...r, ver: { ...r.ver, data: 2 } }, ctxOf());
    expect(p.sameVersion).toBe(false);
    expect(p.verified).toBe(true);
    const v = new Versus({ seed: 14, cfg: defaultConfig('standard'), makeCourse, players: [ghostEntry(p), { kind: 'cpu' }] });
    expect(v.players[0].bot).toBe('ghost-mimic');
  });

  it('対戦の設定が記録と違えば案Bは使わない', () => {
    const r = makeRecord(15);
    const p = prepareGhost(r, ctxOf());
    const cfg = defaultConfig('standard');
    cfg.barrier = { initial: 5, max: 5 };
    const v = new Versus({ seed: 15, cfg, makeCourse, players: [ghostEntry(p), { kind: 'cpu' }] });
    expect(v.players[0].bot).toBe('ghost-mimic');
  });
});

describe('ゴースト：案A（傾向をまねる）', () => {
  it('シードが違えば案Aになり、同じ入力なら同じ結果（決定的）', () => {
    const r = makeRecord(21);
    const p = prepareGhost(r, ctxOf());
    const run = () => {
      const v = finish(new Versus({ seed: 99, cfg: defaultConfig('standard'), makeCourse, players: [ghostEntry(p), ghostEntry(p), { kind: 'cpu' }] }));
      return { players: v.players, st: v.standings(), sums: v.summaries() };
    };
    const a = run();
    expect(a.players[0].bot).toBe('ghost-mimic');
    expect(run()).toEqual(a);
    // 同じ記録でも席が違えば別の乱数列（同じ動きにならない）
    expect(a.sums[0].summary).not.toEqual(a.sums[1].summary);
  });

  it('傾向（迷いの割合・正解率・決める時間）を記録から抜き出し、ゴーストの走りにも出る', () => {
    const cfg = defaultConfig('standard');
    const params = defaultVersusConfig().ghost;
    for (const who of [0, 1]) {
      // 何本かの記録をまとめて傾向を比べる（1本だと件数が少ないため）
      let srcW = 0;
      let srcN = 0;
      let ghW = 0;
      let ghN = 0;
      let cpuW = 0;
      let humanW = 0;
      let humanN = 0;
      for (const seed of [31, 32, 33, 34, 35, 36]) {
        const r = makeRecord(seed, who);
        const p = prepareGhost(r, ctxOf(cfg));
        expect(p.profile).not.toBeNull();
        srcW += p.profile!.waver[0];
        srcN += p.profile!.waver[1];
        // ゴーストで別のコースを走る
        const g = createGame({ seed: seed + 1000, cfg, makeCourse });
        const b = new GhostBrain(p.profile!, params, seed + 1000, 1);
        while (!g.isOver() && g.nextGate < 300) {
          for (const pl of b.planGate(g)) g.input(pl.lane, pl.t);
          g.advanceTo(g.gateTime(g.nextGate));
        }
        const gp = extractProfile(g, g.nextGate);
        ghW += gp.waver[0];
        ghN += gp.waver[1];
        // 比較：普通の CPU（版4までの動き plain）は迷わない。既定の human は迷いの割合 waver のあたりで迷う
        for (const style of ['plain', 'human'] as const) {
          const c = createGame({ seed: seed + 1000, cfg, makeCourse });
          const cb = new CpuBrain('normal', defaultVersusConfig().cpu.normal, seed + 1000, 1, style);
          while (!c.isOver() && c.nextGate < 300) {
            for (const pl of cb.planGate(c)) c.input(pl.lane, pl.t);
            c.advanceTo(c.gateTime(c.nextGate));
          }
          const cp = extractProfile(c, c.nextGate);
          if (style === 'plain') cpuW += cp.waver[0];
          else {
            humanW += cp.waver[0];
            humanN += cp.waver[1];
          }
        }
      }
      const src = srcW / srcN;
      const gh = ghW / ghN;
      expect(src).toBeGreaterThan(0.05);
      expect(Math.abs(gh - src)).toBeLessThan(0.08);
      expect(cpuW).toBe(0);
      expect(humanW / humanN).toBeGreaterThan(0.03);
      expect(humanW / humanN).toBeLessThan(0.2);
    }
  });

  it('抜き出した傾向は JSON にできる（サーバーで保存できる）', () => {
    const p = prepareGhost(makeRecord(41), ctxOf());
    const j = JSON.parse(JSON.stringify(p.profile));
    expect(j).toEqual(p.profile);
  });
});

describe('ゴースト：登録時に保存した傾向を使う（Q-44 の 22、R-49）', () => {
  const extracted = (r: GhostRecord) => prepareGhost(r, ctxOf()).profile!;

  it('今の版の記録に今の GHOST_VERSION の傾向がついていれば、それを使う（照合の再生はする）', () => {
    for (const seed of [51, 52, 53]) {
      const r = makeRecord(seed, seed % 2);
      const own = extracted(r);
      const p0 = prepareGhost(r, ctxOf());
      expect(p0.profileFrom).toBe('extracted');
      // サーバーから JSON で来たものと同じ形
      const withProfile = JSON.parse(JSON.stringify({ ...r, profile: own }));
      const p = prepareGhost(withProfile, ctxOf());
      expect(p.verified).toBe(true);
      expect(p.profileFrom).toBe('stored');
      expect(p.profile).toEqual(own);
      expect(p.inputs).toEqual(p0.inputs);
      expect(p.mode).toBe('mimic');
      // 保存したものが本当に使われる（中身を変えると変わる）
      const changed = { ...own, waver: [own.waver[1], own.waver[1]] };
      const pc = prepareGhost({ ...r, profile: changed }, ctxOf());
      expect(pc.profileFrom).toBe('stored');
      expect(pc.profile!.waver).toEqual([own.waver[1], own.waver[1]]);
      // 渡した値を書き換えても、準備した傾向は変わらない（写しを持つ）
      changed.waver[0] = 0;
      expect(pc.profile!.waver[0]).toBe(own.waver[1]);
    }
  });

  it('版が違う記録・傾向の版や形が違う・ゲート数が合わないときは、保存した傾向を使わない（再生から作る）', () => {
    const r = makeRecord(54);
    const own = extracted(r);
    const cases: unknown[] = [
      null,
      'x',
      { ...own, version: 1 },
      { ...own, version: 3 },
      { ...own, gates: own.gates + 1 },
      { ...own, acc: { ...own.acc, all: [5, 3] } },
      { ...own, latency: [{ interval: 2000, ms: [1, 'x'] }] },
      { ...own, stay: [1] },
      { ...own, waverGapMs: [Infinity] },
      { ...own, acc: { ...own.acc, byDiff: { 0: [1, 2, 3] } } },
    ];
    for (const prof of cases) {
      const p = prepareGhost({ ...r, profile: prof }, ctxOf());
      expect(p.verified).toBe(true);
      expect(p.profileFrom).toBe('extracted');
      expect(p.profile).toEqual(own);
    }
    // 記録の版が今と違う：保存した傾向は使わない（版をまたがない）。再生が合うときの今までの扱い（案A）は変えない
    const other = { ...r, ver: { ...VER, rule: VER.rule + 1 }, profile: { ...own, waver: [0, own.waver[1]] } };
    const po = prepareGhost(other, ctxOf());
    expect(po.sameVersion).toBe(false);
    expect(po.profileFrom).toBe('extracted');
    expect(po.profile).toEqual(own);
  });

  it('照合できない記録は、傾向がついていても普通の CPU', () => {
    const r = makeRecord(55);
    const own = extracted(r);
    for (const bad of [{ ...r, score: r.score + 1, profile: own }, { ...r, log: '!!!', profile: own }, { ...r, seed: r.seed + 1, profile: own }]) {
      const p = prepareGhost(bad, ctxOf());
      expect(p.verified).toBe(false);
      expect(p.profile).toBeNull();
      expect(p.profileFrom).toBeNull();
      expect(p.mode).toBe('cpu');
    }
  });

  it('normalizeGhostProfile：JSON にしたものは元と同じ、並びはそろえる、どんな値でも落ちない', () => {
    const own = extracted(makeRecord(56, 1));
    expect(normalizeGhostProfile(JSON.parse(JSON.stringify(own)))).toEqual(own);
    const shuffled = { ...own, latencyAfterStop: [...own.latencyAfterStop].reverse(), latency: [...own.latency].reverse().map((b) => ({ ...b, ms: [...b.ms].reverse() })) };
    expect(normalizeGhostProfile(shuffled)).toEqual(own);
    expect(normalizeGhostProfile({ ...own, acc: { ...own.acc, byGenre: undefined } })).toEqual(own);
    for (const v of [undefined, null, 0, [], {}, { version: 2 }, { ...own, latency: null }, { ...own, acc: null }, { ...own, minInterval: NaN }]) {
      expect(normalizeGhostProfile(v)).toBeNull();
    }
  });
});
