import type { Lane } from '../src/core/config.ts';
import { createGame } from '../src/core/replay.ts';
import { Rng } from '../src/core/rng.ts';
import { courseFactory, DATA_VERSION_STR } from '../src/app/run.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';

/**
 * 画面と同じ流れ（ばらばらのフレームの刻み・遅れて届く入力）で、ランキングの対象の設定（OFFICIAL）のゲームを遊ぶ。
 * 正解率 accuracy で正解レーンへ動く。maxMs までに終わらなければそこで止める
 */
export function playOfficial(seed: number, opt: { rngSeed?: number; accuracy?: number; maxMs?: number } = {}) {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg), dataVersion: DATA_VERSION_STR });
  const r = new Rng(opt.rngSeed ?? seed + 7);
  const acc = opt.accuracy ?? 0.85;
  const maxMs = opt.maxMs ?? 30 * 60 * 1000;
  let frame = 0;
  let decided = -1;
  while (g.status === 'playing' && frame < maxMs) {
    frame += 12 + r.int(12);
    g.advanceTo(frame);
    const next = g.nextGate;
    if (next !== decided && g.status === 'playing') {
      decided = next;
      const ans = g.gate(next).answerLane;
      const lane = (r.chance(acc) ? ans : 1 - ans) as Lane;
      // 少し遅れて届く入力も混ぜる（現在時刻に寄せて記録される）
      g.input(lane, frame - (r.chance(0.3) ? r.int(20) : 0));
    }
  }
  return g;
}
