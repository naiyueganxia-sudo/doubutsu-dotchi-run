import { describe, expect, it } from 'vitest';
import { defaultConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import { Game, type GameEvent } from '../src/core/game.ts';
import { Rng } from '../src/core/rng.ts';
import { FixedCourse, RandomCourse } from '../src/core/stubCourse.ts';
import { Tempo } from '../src/core/tempo.ts';

/** テスト用の基本設定：通過間隔 1000ms 一定（レベル上昇なし）、T[i] = 1000 + 1000i、移動150ms、B θ=0.5、ミス後の停止なし */
function baseCfg(mod?: (c: GameConfig) => void): GameConfig {
  const c = defaultConfig('standard');
  c.tempo = { initialIntervalMs: 1000, minIntervalMs: 500, levelStepGates: 1000 };
  c.leadInGates = 1;
  c.recovery = { pauseMs: 0 }; // ミス後の停止は tests/core-recovery.test.ts で確かめる
  mod?.(c);
  return c;
}

function mk(answers: Lane[], mod?: (c: GameConfig) => void): Game {
  const cfg = baseCfg(mod);
  return new Game(cfg, new FixedCourse(answers), new Tempo(cfg));
}

/** 各ゲートの正解レーンへ、前のゲートの通過時刻ちょうどに入力する（＝そのゲート向けの入力） */
function playPerfect(g: Game, n: number): void {
  for (let i = 0; i < n && g.status === 'playing'; i++) {
    const t = i === 0 ? 0 : g.gateTime(i - 1);
    g.input(g.gate(i).answerLane, t);
  }
  if (g.status === 'playing') g.advanceTo(g.gateTime(n - 1));
}

const gates = (ev: GameEvent[]) => ev.filter((e) => e.type === 'gate');

describe('時間と位置', () => {
  it('ゲート時刻：T[0] = round(leadIn × 間隔)、以降は間隔ずつ', () => {
    const g = mk([0]);
    expect(g.gateTime(0)).toBe(1000);
    expect(g.gateTime(1)).toBe(2000);
    expect(g.gateTime(9)).toBe(10000);
    const s = new Game(defaultConfig('standard'), new FixedCourse([0]), new Tempo(defaultConfig('standard')));
    expect(s.gateTime(0)).toBe(3000); // 1.5 × 2000
  });

  it('速度はレベルの境目のゲートを通過した直後から変わる', () => {
    const cfg = defaultConfig('standard'); // 2000ms, 10問ごと, 最初の上昇は速度
    const g = new Game(cfg, new FixedCourse([0]), new Tempo(cfg));
    expect(g.gateTime(9) - g.gateTime(8)).toBe(2000);
    expect(g.gateTime(10) - g.gateTime(9)).toBe(1667); // round(2000 / 1.2)
  });

  it('前進位置はゲート単位で線形補間', () => {
    const g = mk([0]);
    expect(g.positionAt(1000)).toBe(0);
    expect(g.positionAt(1500)).toBe(0.5);
    expect(g.positionAt(3000)).toBe(2);
    expect(g.positionAt(3250)).toBe(2.25);
    expect(g.positionAt(0)).toBe(-1);
    expect(g.positionAt(100000)).toBe(99);
  });
});

describe('移動と入力', () => {
  it('同一レーン連続通過：入力なしで同じレーンの正解が続く。同じレーンへの入力は無視', () => {
    const g = mk([0, 0, 0, 0, 0]);
    expect(g.input(0, 10)).toBe(false);
    g.advanceTo(5000);
    expect(g.correct).toBe(5);
    expect(g.inputs).toEqual([]);
  });

  it('同じ方向の再入力は移動を再開始しない', () => {
    const g = mk([1]);
    expect(g.input(1, 100)).toBe(true);
    expect(g.input(1, 200)).toBe(false);
    expect(g.mover.posAt(250)).toBe(150);
    expect(g.mover.xAt(175)).toBeCloseTo(75 / 150);
    expect(g.inputs).toEqual([{ t: 100, lane: 1 }]);
  });

  it('移動途中の逆方向入力はその位置から折り返す', () => {
    const g = mk([0]);
    g.input(1, 900);
    g.input(0, 960); // 60 進んだところで折り返す
    expect(g.mover.posAt(960)).toBe(60);
    expect(g.mover.posAt(1000)).toBe(20);
    g.advanceTo(1000);
    expect(g.stats[0].correct).toBe(true); // 中央線(75)に届いていないので左のまま
    expect(g.stats[0].lastInputT).toBe(960);
  });

  it('中央線を越えてから折り返すと、B方式では一度右に切り替わったとみなす（ヒステリシス）', () => {
    const g = mk([1]);
    g.input(1, 800);
    g.input(0, 900); // 100 進んだ（閾値75を越えた）ところで折り返す
    // 1000 の位置は 0（900 から 100 戻る）だが、左側の閾値 150-75=75 を下回ったので左に戻っている
    g.advanceTo(1000);
    expect(g.stats[0].judgedLane).toBe(0);
    const h = mk([1]);
    h.input(1, 800);
    h.input(0, 960); // 160→150 で頭打ち、960 で折り返し、1000 で位置110（まだ右）
    h.advanceTo(1000);
    expect(h.stats[0].judgedLane).toBe(1);
  });

  it('現在時刻より前の入力は現在時刻に寄せて記録する。時刻は切り捨て', () => {
    const g = mk([0, 0]);
    g.advanceTo(1500);
    expect(g.input(1, 1200)).toBe(true);
    expect(g.inputs[0]).toEqual({ t: 1500, lane: 1 });
    expect(g.input(0, 1600.9)).toBe(true);
    expect(g.inputs[1]).toEqual({ t: 1600, lane: 0 });
  });
});

describe('境界時刻', () => {
  it('Tちょうどの入力は次のゲート扱い（C方式）', () => {
    const g = mk([1, 1], (c) => (c.judge.mode = 'C'));
    g.input(1, 1000);
    expect(g.stats[0].correct).toBe(false);
    g.advanceTo(2000);
    expect(g.stats[1].correct).toBe(true);
    const h = mk([1], (c) => (c.judge.mode = 'C'));
    h.input(1, 999);
    h.advanceTo(1000);
    expect(h.stats[0].correct).toBe(true);
  });

  it('Tちょうどの入力は次のゲート扱い（B方式でも同じ）', () => {
    const g = mk([0, 1]);
    g.input(1, 1000); // ゲート0は左のまま正解、ゲート1に向けて移動
    expect(g.stats[0].correct).toBe(true);
    g.advanceTo(2000);
    expect(g.stats[1].correct).toBe(true);
  });

  it('B方式：閾値ちょうどに達したら切替済み（以上）', () => {
    const ok = mk([1]);
    ok.input(1, 1000 - 75);
    ok.advanceTo(1000);
    expect(ok.stats[0].correct).toBe(true);
    const ng = mk([1]);
    ng.input(1, 1000 - 74);
    ng.advanceTo(1000);
    expect(ng.stats[0].correct).toBe(false);
    expect(ng.stats[0].moveLate).toBe(true);
    expect(ng.moveLateMisses).toBe(1);
  });

  it('B方式 θ=1.0：移動完了ちょうどで切替', () => {
    const ok = mk([1], (c) => (c.judge.thresholdB = 1));
    ok.input(1, 850);
    ok.advanceTo(1000);
    expect(ok.stats[0].correct).toBe(true);
    const ng = mk([1], (c) => (c.judge.thresholdB = 1));
    ng.input(1, 851);
    ng.advanceTo(1000);
    expect(ng.stats[0].correct).toBe(false);
  });

  it('B/Cの判定差：直前入力はCでは正解、Bでは移動遅延ミス', () => {
    const run = (mod: (c: GameConfig) => void, t: number) => {
      const g = mk([1], mod);
      g.input(1, t);
      g.advanceTo(1000);
      return g.stats[0];
    };
    const C = (c: GameConfig) => (c.judge.mode = 'C');
    const B05 = (c: GameConfig) => (c.judge.thresholdB = 0.5);
    const B10 = (c: GameConfig) => (c.judge.thresholdB = 1);
    expect(run(C, 999).correct).toBe(true);
    expect(run(C, 999).moveLate).toBe(false);
    expect(run(B05, 999).correct).toBe(false);
    expect(run(B05, 999).moveLate).toBe(true);
    expect(run(B05, 900).correct).toBe(true);
    expect(run(B10, 900).correct).toBe(false);
    expect(run(B10, 850).correct).toBe(true);
  });

  it('θ=0 とC方式は判定が一致する', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const run = (mod: (c: GameConfig) => void) => {
        const cfg = baseCfg((c) => {
          c.barrier = { initial: 1000, max: 1000 };
          mod(c);
        });
        const tempo = new Tempo(cfg);
        const g = new Game(cfg, new RandomCourse(seed, (i) => tempo.stateForGate(i)), tempo);
        const r = new Rng(seed);
        let t = 0;
        while (t < 40000) {
          t += r.int(400);
          g.input(r.chance(0.5) ? 1 : 0, t);
        }
        g.advanceTo(40000);
        return g;
      };
      const b0 = run((c) => (c.judge.thresholdB = 0));
      const c = run((c) => (c.judge.mode = 'C'));
      expect(b0.stats.map((s) => s.judgedLane)).toEqual(c.stats.map((s) => s.judgedLane));
      expect(b0.score).toBe(c.score);
    }
  });
});

describe('フレーム刻みに依存しない', () => {
  function makeInputs(seed: number, end: number): { t: number; lane: Lane }[] {
    const r = new Rng(seed ^ 0x5555);
    const out: { t: number; lane: Lane }[] = [];
    let t = 0;
    while (true) {
      t += r.int(700);
      if (t >= end) break;
      out.push({ t, lane: r.chance(0.5) ? 1 : 0 });
    }
    return out;
  }

  function newGame(seed: number, mode: 'B' | 'C'): Game {
    const cfg = defaultConfig('short');
    cfg.judge.mode = mode;
    cfg.barrier = { initial: 6, max: 6 };
    const tempo = new Tempo(cfg);
    return new Game(cfg, new RandomCourse(seed, (i) => tempo.stateForGate(i)), tempo);
  }

  /** 刻み列 steps（次のフレーム時刻を返す）で進め、各フレームの前にそれまでの入力を渡す */
  function runWith(seed: number, mode: 'B' | 'C', end: number, nextFrame: (t: number) => number) {
    const g = newGame(seed, mode);
    const inputs = makeInputs(seed, end);
    let k = 0;
    const events: GameEvent[] = [];
    let f = 0;
    while (f < end) {
      f = Math.min(end, nextFrame(f));
      while (k < inputs.length && inputs[k].t <= f) {
        g.input(inputs[k].lane, inputs[k].t);
        k++;
      }
      g.advanceTo(f);
      events.push(...g.drainEvents());
    }
    return { sum: g.summary(), stats: g.stats, events, inputs: g.inputs };
  }

  it('1ms刻み・ランダム刻み・一括で同じ結果', () => {
    const end = 60000;
    for (const mode of ['B', 'C'] as const) {
      for (const seed of [3, 17]) {
        const a = runWith(seed, mode, end, (t) => t + 1);
        const r = new Rng(seed * 31);
        const b = runWith(seed, mode, end, (t) => t + 1 + r.int(50) + (r.chance(0.05) ? r.int(2000) : 0));
        const c = runWith(seed, mode, end, () => end);
        expect(b).toEqual(a);
        expect(c).toEqual(a);
        expect(a.stats.length).toBeGreaterThan(5);
      }
    }
  });
});

describe('得点・バリア・終了', () => {
  it('正解点は整数計算（基礎100 × 速度倍率 × 難易度倍率）', () => {
    const cfg = baseCfg();
    const tempo = new Tempo(cfg);
    const g = new Game(cfg, new FixedCourse([0, 0, 0], (i) => [{ q: 1, c: 1 }, { q: 2, c: 1 }, { q: 3, c: 3 }][i]), tempo);
    g.advanceTo(3000);
    // wQ=wC=0.25 → 100, 125, 200
    expect(g.stats.map((s) => s.points)).toEqual([100, 125, 200]);
    expect(g.diffMult100(2, 3)).toBe(175);
  });

  it('バリアが0になったゲートで終了し、以降は何も起きない', () => {
    const g = mk([1, 1, 0, 1, 0]);
    g.advanceTo(10000);
    expect(g.status).toBe('over');
    expect(g.overGate).toBe(3);
    expect(g.nextGate).toBe(4);
    expect(g.now).toBe(4000);
    const ev = g.drainEvents();
    expect(ev[ev.length - 1]).toMatchObject({ type: 'over', index: 3, t: 4000, gates: 4 });
    expect(g.input(1, 11000)).toBe(false);
    g.advanceTo(20000);
    expect(g.drainEvents()).toEqual([]);
    expect(g.stats.length).toBe(4);
  });

  it('二重判定しない：同じ時刻・戻る時刻で進めても1回だけ', () => {
    const g = mk([0, 0]);
    g.advanceTo(1000);
    g.advanceTo(1000);
    g.advanceTo(500);
    g.input(0, 900);
    g.advanceTo(1999);
    expect(gates(g.drainEvents()).length).toBe(1);
    expect(g.stats.length).toBe(1);
    expect(g.correct).toBe(1);
  });

  it('処理順：判定 → 報酬 → レベル上昇。終了したゲートではレベル上昇を通知しない', () => {
    const g = mk(Array(10).fill(0), (c) => (c.tempo.levelStepGates = 10));
    g.advanceTo(10000);
    const ev = g.drainEvents().slice(-3);
    expect(ev.map((e) => e.type)).toEqual(['gate', 'reward', 'levelUp']);
    expect(ev.every((e) => e.index === 9)).toBe(true);

    const h = mk([...Array(7).fill(0), 1, 1, 1], (c) => (c.tempo.levelStepGates = 10));
    h.advanceTo(10000);
    const ev2 = h.drainEvents();
    expect(ev2.map((e) => e.type).slice(-2)).toEqual(['gate', 'over']);
    expect(ev2.some((e) => e.type === 'levelUp')).toBe(false);
  });

  it('コンボは演出用で得点に影響しない', () => {
    const g = mk([0, 0, 1, 0, 0, 0]);
    g.advanceTo(6000);
    expect(g.maxCombo).toBe(3);
    expect(g.combo).toBe(3);
    expect(g.normalScore).toBe(500);
  });
});

describe('移動遅延ミスの推定', () => {
  it('目標レーンが正解でも届いていなければ記録、C方式では記録しない', () => {
    const g = mk([1, 0]);
    g.input(1, 990);
    g.advanceTo(1000);
    expect(g.stats[0].moveLate).toBe(true);
    expect(g.stats[0].targetLane).toBe(1);
    expect(g.stats[0].lastInputT).toBe(990);
    // 判断そのものが違う場合（目標レーンも不正解）は移動遅延ではない
    g.advanceTo(2000);
    expect(g.stats[1].correct).toBe(false);
    expect(g.stats[1].moveLate).toBe(false);
  });
});

describe('補助：完璧なプレイ', () => {
  it('前ゲート通過ちょうどの入力で全問正解できる（B θ=1.0、標準プリセット）', () => {
    const cfg = defaultConfig('standard');
    cfg.judge.thresholdB = 1;
    const tempo = new Tempo(cfg);
    const g = new Game(cfg, new RandomCourse(42, (i) => tempo.stateForGate(i)), tempo);
    playPerfect(g, 300);
    expect(g.correct).toBe(300);
    expect(g.miss).toBe(0);
  });
});
