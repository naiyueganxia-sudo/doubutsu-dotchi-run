import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import { ghostEntry, prepareGhost, type GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog } from '../src/core/replay.ts';
import { replayVersus, type VersusEntry } from '../src/core/versus.ts';
import { courseFactory } from '../src/app/run.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { onlineGhostContext, onlineVersusSetup, prepareOnlineGhosts } from '../src/online/setup.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/**
 * 対戦のサーバーの「軽い検証」（Q-41、2026-12-08）：ゴーストの準備・終わったあとの照合を、問題を作らない骨組みのコース（CourseSkeleton）でする。
 * 普通のコースでしたときと結果が同じであること。
 */

function record(seed: number, rank: number, animal = 'sheep'): GhostRecord {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
  playHumanLike(g, HUMANLIKES[rank % HUMANLIKES.length]!, seed, 20 * 60_000);
  const s = g.summary();
  return { id: 100 + rank, rank, animal, score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}

const RECORDS = [record(11, 1), record(22, 2, 'cat'), record(33, 3, 'fox'), record(44, 4)];

describe('骨組みのコースでの軽い検証（Q-41）', () => {
  it('ゴーストの準備：骨組みのコースでも、普通のコースで準備したときと全部同じ', () => {
    const { courseCfg } = rankingSetup();
    const full = { ...onlineGhostContext(), makeCourse: courseFactory(courseCfg) };
    const a = prepareOnlineGhosts(RECORDS);
    const b = RECORDS.map((r) => prepareGhost(r, full));
    expect(a.every((g) => g.record !== null)).toBe(true);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('照合（replayVersus）：人・CPU・ゴーストの対戦で、骨組みのコースと普通のコースの結果が同じ', () => {
    const ghosts = prepareOnlineGhosts(RECORDS.slice(0, 2));
    for (const seed of [5, 77, 4242]) {
      const entries: VersusEntry[] = [{ kind: 'human', animal: null }, { kind: 'cpu', level: 'weak' }, { kind: 'cpu', level: 'strong' }, ghostEntry(ghosts[0]!), ghostEntry(ghosts[1]!)];
      // 人の入力：同じシードのコースを人らしく遊んだ記録
      const { cfg, courseCfg } = rankingSetup();
      const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
      playHumanLike(g, HUMANLIKES[seed % HUMANLIKES.length]!, seed, 10 * 60_000);
      const logs = [{ player: 0, inputs: g.inputs.map(({ t, lane }) => ({ t, lane })) }];
      const limit = 30 * 60_000;
      const a = replayVersus(onlineVersusSetup(seed, entries, undefined, 'full'), logs, limit);
      const b = replayVersus(onlineVersusSetup(seed, entries, undefined, 'skeleton'), logs, limit);
      expect(a.isOver()).toBe(true);
      expect(b.endedAt).toBe(a.endedAt);
      expect(JSON.stringify(b.standings())).toBe(JSON.stringify(a.standings()));
      expect(b.summaries()).toEqual(a.summaries());
      expect(a.players.map((_, i) => b.seatInputs(i))).toEqual(a.players.map((_, i) => a.seatInputs(i)));
    }
  }, 30_000);
});
