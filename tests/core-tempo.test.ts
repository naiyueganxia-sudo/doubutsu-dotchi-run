import { describe, expect, it } from 'vitest';
import { TEMPO_ORDER, defaultConfig, type TempoPresetId } from '../src/core/config.ts';
import { Game } from '../src/core/game.ts';
import { RandomCourse } from '../src/core/stubCourse.ts';
import { Tempo } from '../src/core/tempo.ts';

describe('テンポ3プリセット', () => {
  // 速度は 速度→選択肢→速度→問題 の奇数レベルで上がる。n 回目の速度上昇はレベル 2n-1
  const expectCap: Record<TempoPresetId, { first: number[]; min: number; capLevel: number }> = {
    // 1500 / (1 + 0.2n) → 1250, 1071, 938, 833 … 14回目で 394.7 → 400
    short: { first: [1500, 1250, 1250, 1071, 1071, 938], min: 400, capLevel: 27 },
    // 2000 / (1 + 0.2n) … 15回目でちょうど 500
    standard: { first: [2000, 1667, 1667, 1429, 1429, 1250], min: 500, capLevel: 29 },
    // 2500 / (1 + 0.2n) … 16回目で 595.2 → 600
    long: { first: [2500, 2083, 2083, 1786, 1786, 1563], min: 600, capLevel: 31 },
  };

  for (const id of TEMPO_ORDER) {
    it(`${id}：間隔・上限・上限後の継続`, () => {
      const cfg = defaultConfig(id);
      const tempo = new Tempo(cfg);
      const e = expectCap[id];
      expect([0, 1, 2, 3, 4, 5].map((L) => tempo.state(L).intervalMs)).toEqual(e.first);
      expect(tempo.speedCapLevel()).toBe(e.capLevel);
      expect(tempo.state(e.capLevel - 1).intervalMs).toBeGreaterThan(e.min);
      // 間隔は単調に減り、上限（最短）より短くならない
      let prev = Infinity;
      for (let L = 0; L < 200; L++) {
        const s = tempo.state(L);
        expect(s.intervalMs).toBeLessThanOrEqual(prev);
        expect(s.intervalMs).toBeGreaterThanOrEqual(e.min);
        prev = s.intervalMs;
      }
      expect(tempo.state(199).intervalMs).toBe(e.min);
      expect(tempo.state(199).q).toBe(cfg.questionLevelMax);
      expect(tempo.state(199).c).toBe(cfg.choiceLevelMax);

      // 上限後もゲームは続く（完璧なプレイで上限レベルを大きく越えても進む）
      const g = new Game(cfg, new RandomCourse(7, (i) => tempo.stateForGate(i)), tempo);
      const gatesPastCap = (e.capLevel + 10) * cfg.tempo.levelStepGates;
      for (let i = 0; i < gatesPastCap; i++) g.input(g.gate(i).answerLane, i === 0 ? 0 : g.gateTime(i - 1));
      g.advanceTo(g.gateTime(gatesPastCap - 1));
      expect(g.status).toBe('playing');
      expect(g.nextGate).toBe(gatesPastCap);
      expect(g.stats[gatesPastCap - 1].intervalMs).toBe(e.min);
      expect(g.level).toBe(e.capLevel + 10);
    });
  }

  it('レベルは全体の通過ゲート数で決まる', () => {
    const tempo = new Tempo(defaultConfig('short'));
    expect([0, 4, 5, 9, 10].map((i) => tempo.levelOfGate(i))).toEqual([0, 0, 1, 1, 2]);
  });

  it('上昇の順番：速度→選択肢→速度→問題', () => {
    const tempo = new Tempo(defaultConfig('standard'));
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((L) => tempo.state(L).raised)).toEqual([
      'speed', 'choice', 'speed', 'question', 'speed', 'choice', 'speed', 'question',
    ]);
    expect(tempo.state(8)).toMatchObject({ q: 3, c: 3, speedUps: 4 });
  });

  it('得点用の速度倍率：effective は実速度比、step は 1+0.2n', () => {
    const cfg = defaultConfig('short');
    const t1 = new Tempo(cfg);
    expect(t1.speedMult100(t1.state(3))).toBe(140); // 1500/1071 = 1.4006
    expect(t1.speedMult100(t1.state(200))).toBe(375); // 1500/400
    cfg.score.speedMultMode = 'step';
    const t2 = new Tempo(cfg);
    expect(t2.speedMult100(t2.state(3))).toBe(140);
    expect(t2.speedMult100(t2.state(200))).toBe(380); // 上限到達までの14回 → 1 + 0.2×14
  });

  it('間隔は整数計算で丸める（1500 ÷ 4.8 = 312.5 → 313）', () => {
    const cfg = defaultConfig('short');
    cfg.tempo.minIntervalMs = 100;
    cfg.levelUpPattern = ['speed'];
    expect(new Tempo(cfg).intervalFor(19)).toBe(313);
  });
});

describe('cappedStepPolicy', () => {
  it('noop：上限に達した種類の回は何も上がらない', () => {
    const tempo = new Tempo(defaultConfig('standard'));
    // レベル10 は「選択肢」の回だが c はレベル6で上限3に達している
    expect(tempo.state(10).raised).toBeNull();
    expect(tempo.state(10).speedUps).toBe(5);
    expect(tempo.state(11).raised).toBe('speed');
    expect(tempo.state(12).raised).toBeNull(); // 問題も上限
  });

  it('next：パターン上の次の、上限でない種類を上げる', () => {
    const cfg = defaultConfig('standard');
    cfg.cappedStepPolicy = 'next';
    const tempo = new Tempo(cfg);
    expect(tempo.state(10).raised).toBe('speed');
    expect(tempo.state(10).speedUps).toBe(6);
    // レベル9以降は毎レベル速度が上がるので上限が早く来る：レベル9で5回目 → 15回目はレベル19
    expect(tempo.speedCapLevel()).toBe(19);
    // 全部上限なら何も上がらない
    expect(tempo.state(30).raised).toBeNull();
  });
});

describe('速度倍率の増分（speedMultStep）を変えたとき', () => {
  function tempoOf(initial: number, min: number, step: number): Tempo {
    const cfg = defaultConfig('standard');
    cfg.tempo = { initialIntervalMs: initial, minIntervalMs: min, levelStepGates: 10 };
    cfg.speedMultStep = step;
    return new Tempo(cfg);
  }

  it('0.3（浮動小数では 30.000000000000004）も整数 30 として計算する：2500/(1+0.3n)', () => {
    const t = tempoOf(2500, 500, 0.3);
    // n = 0..6 → 2500, 1923.08, 1562.5, 1315.79, 1136.36, 1000, 892.86（x.5 は切り上げ）
    expect([0, 1, 3, 5, 7, 9, 11].map((L) => t.state(L).intervalMs)).toEqual([2500, 1923, 1563, 1316, 1136, 1000, 893]);
    // 13回目 510.2、14回目 480.8 → 最短 500（レベル 2×14−1 = 27）
    expect(t.state(25).intervalMs).toBe(510);
    expect(t.speedCapLevel()).toBe(27);
    // 得点の速度倍率（effective）＝ 最初の間隔 ÷ 今の間隔
    expect(t.speedMult100(t.state(0))).toBe(100);
    expect(t.speedMult100(t.state(9))).toBe(250);
    expect(t.speedMult100(t.state(27))).toBe(500);
  });

  it('0.25：2500/(1+0.25n)、上限はレベル31', () => {
    const t = tempoOf(2500, 500, 0.25);
    expect([0, 1, 3, 5, 11].map((L) => t.state(L).intervalMs)).toEqual([2500, 2000, 1667, 1429, 1000]);
    expect(t.speedCapLevel()).toBe(31);
  });

  it('0.29（浮動小数では 28.999999999999996）も整数 29 として計算する', () => {
    const t = tempoOf(2000, 500, 0.29);
    expect(t.state(1).intervalMs).toBe(Math.round(200000 / 129));
  });
});
