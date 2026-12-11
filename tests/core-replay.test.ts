import { describe, expect, it } from 'vitest';
import { RULE_VERSION, defaultConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import { decodeLog, encodeLog, replay, createGame, type CourseFactory } from '../src/core/replay.ts';
import { Rng } from '../src/core/rng.ts';
import { RandomCourse } from '../src/core/stubCourse.ts';

const makeCourse: CourseFactory = (seed, tempo) => new RandomCourse(seed, (i) => tempo.stateForGate(i));

describe('操作記録のエンコード', () => {
  it('往復で一致', () => {
    const log = [
      { t: 0, lane: 1 as Lane },
      { t: 0, lane: 0 as Lane },
      { t: 1234, lane: 1 as Lane },
      { t: 999999, lane: 0 as Lane },
    ];
    const s = encodeLog(log);
    expect(s).not.toBeNull();
    expect(decodeLog(s!)).toEqual(log);
    expect(encodeLog([])).toBe('');
    expect(decodeLog('')).toEqual([]);
  });

  it('不正な記録は null', () => {
    expect(encodeLog([{ t: 10, lane: 1 }, { t: 5, lane: 0 }])).toBeNull();
    expect(encodeLog([{ t: 1.5, lane: 1 }])).toBeNull();
    expect(encodeLog([{ t: -1, lane: 1 }])).toBeNull();
    expect(decodeLog('1,,2')).toBeNull();
    expect(decodeLog('A')).toBeNull();
    expect(decodeLog('zzzzzzzzzzz')).toBeNull();
  });
});

describe('記録からの再生', () => {
  function play(seed: number, cfg: GameConfig, late: boolean) {
    const g = createGame({ seed, cfg, makeCourse, dataVersion: 'test-1' });
    const r = new Rng(seed + 99);
    let t = 0;
    let frame = 0;
    // 遅れて届く入力（late）も混ぜる：現在時刻に寄せて記録されるので再生と一致するはず
    while (g.status === 'playing' && t < 600000) {
      frame += 16 + r.int(10);
      g.advanceTo(frame);
      if (r.chance(0.12)) {
        t = late ? frame - r.int(40) : frame;
        // 7割は正解側へ
        const ans = g.gate(g.nextGate).answerLane;
        g.input(r.chance(0.7) ? ans : ((1 - ans) as Lane), t);
      }
      t = frame;
    }
    return g;
  }

  for (const mode of ['B', 'C'] as const) {
    it(`記録から再生すると同じ結果（${mode}）`, () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const cfg = defaultConfig('short');
        cfg.judge.mode = mode;
        const g = play(seed, cfg, seed % 2 === 0);
        expect(g.status).toBe('over');
        const s = encodeLog(g.inputs)!;
        const log = decodeLog(s)!;
        const res = replay({ seed, cfg, makeCourse, dataVersion: 'test-1' }, log);
        expect(res.ruleVersion).toBe(RULE_VERSION);
        expect(res.ended).toBe('over');
        expect(res.acceptedInputs).toBe(log.length);
        const { game, ...rest } = res;
        expect(rest).toMatchObject(g.summary());
        expect(game.stats).toEqual(g.stats);
      }
    });
  }

  it('記録がなくても終了まで進む（上限時間つき）', () => {
    const cfg = defaultConfig('standard');
    const res = replay({ seed: 9, cfg, makeCourse }, []);
    expect(res.ended).toBe('over');
    expect(res.barrier).toBe(0);
    expect(res.dataVersion).toBe('');
  });

  it('終わらない記録は上限時間で止める', () => {
    const cfg = defaultConfig('standard');
    cfg.barrier = { initial: 1e9, max: 1e9 };
    const res = replay({ seed: 9, cfg, makeCourse }, [], 60000);
    expect(res.ended).toBe('timeLimit');
    expect(res.timeMs).toBe(60000);
  });
});
