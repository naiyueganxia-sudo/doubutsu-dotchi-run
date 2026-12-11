import { describe, expect, it } from 'vitest';
import type { Lane } from '../src/core/config.ts';
import type { Game } from '../src/core/game.ts';
import { createGame } from '../src/core/replay.ts';
import { Rng } from '../src/core/rng.ts';
import { courseFactory } from '../src/app/run.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { botCheck, decisionTimes } from '../src/online/botCheck.ts';
import { defaultOnlineConfig, parseDevPrefs } from '../src/online/config.ts';
import { HUMANLIKES, playHumanLike, type HumanLike } from '../sim/humanlike.ts';
import { autoPlay, TestEnv } from './online-harness.ts';

/**
 * 対戦のあとの bot らしさの印（Q-53 ⑥・docs/online-design.md 18章。ユーザー決定 2026-12-11 R-49）。印をつけて数えるだけ（罰しない）。
 * しきい値は、合成の人（sim/humanlike.ts）が引っかからず、決まった待ち時間で動く雑な bot が引っかかる側に置いた（18.3）。
 */

const P = defaultOnlineConfig();
const { cfg, courseCfg } = rankingSetup();
const mk = (seed: number): Game => createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });

/** 前のゲートを通ってから lat ミリ秒で、acc の割合で正解のレーンへ動く（合成の bot） */
function playBot(g: Game, seed: number, lat: (r: Rng, intervalMs: number) => number, acc = 1, maxGates = 300): void {
  const r = new Rng(seed);
  while (!g.isOver() && g.nextGate < maxGates) {
    const i = g.nextGate;
    const T = g.gateTime(i);
    const gate = g.gate(i);
    const base = i === 0 ? 0 : g.gateTime(i - 1);
    const want = (r.next() < acc ? gate.answerLane : 1 - gate.answerLane) as Lane;
    const t = Math.floor(base + lat(r, g.tempo.stateForGate(i).intervalMs));
    if (g.mover.target !== want && t < T && t >= g.now) g.input(want, t);
    g.advanceTo(T);
  }
}

/** sim のプロフィールに、とても落ち着いた人（ばらつきが小さい）を足したもの（誤検知を見る側） */
const STEADY: HumanLike = { id: 'h-steadier', baseAcc: 0.95, dropQ: 0.03, dropC: 0.03, genreSpread: 0.04, latMedianMs: 500, latSigma: 0.18, speedExp: 0.5, waver: 0.03, moveDuringStop: 0.5 };

describe('bot らしさの計算（src/online/botCheck.ts）', () => {
  it('決める時間：前のゲートからの時間。入力のないゲート・停止のすぐあと・最初のゲートは数えない', () => {
    const g = mk(5);
    playBot(g, 1, () => 300, 1, 40);
    const d = decisionTimes(g);
    expect(d.length).toBeGreaterThan(5);
    expect(d.every((x) => x.ms === 300)).toBe(true);
    expect(d.length).toBeLessThan(g.stats.length); // 同じレーンのまま通ったゲートは数えない
  });

  it('合成の人（sim の6種・各40回、約2〜4分）には印がつかない', () => {
    for (const h of [...HUMANLIKES, STEADY]) {
      for (let s = 1; s <= 40; s++) {
        const g = mk(s * 101);
        playHumanLike(g, h, s, (120 + (s % 3) * 60) * 1000);
        expect(botCheck(g, P).flags, `${h.id} seed ${s}`).toEqual([]);
      }
    }
  });

  it('決まった待ち時間で動く bot には regular、早すぎる bot には fast がつく。全問正解が続けば streak', () => {
    const g1 = mk(7);
    playBot(g1, 1, () => 250);
    expect(botCheck(g1, P).flags).toEqual(['regular', 'streak']);
    const g2 = mk(7);
    playBot(g2, 1, (r) => 10 + 30 * r.next());
    expect(botCheck(g2, P).flags).toContain('fast');
    // 間隔に合わせて決める bot も regular（比で見る）
    const g3 = mk(7);
    playBot(g3, 1, (_r, iv) => 0.3 * iv);
    expect(botCheck(g3, P).flags).toContain('regular');
  });

  it('人らしくばらつかせた bot は見つけられない（限界。18.4）', () => {
    const g = mk(9);
    playBot(g, 1, (r) => 300 + 500 * r.next(), 0.97, 120);
    expect(botCheck(g, P).flags).toEqual([]);
  });

  it('短い走り（測れたゲートが botCheckMinDecisions 未満）では、決める時間の印をつけない', () => {
    const g = mk(7);
    playBot(g, 1, () => 250, 1, 20);
    expect(botCheck(g, P).decisions).toBeLessThan(P.botCheckMinDecisions);
    expect(botCheck(g, P).flags).toEqual([]);
  });

  it('開発者画面の値の点検', () => {
    const v = { botCheck: 'off', botCheckMinDecisions: 10, botCheckFastMs: 100, botCheckFastShare: 0.3, botCheckMaxSpread: 0.1, botCheckStreak: 0 };
    expect(parseDevPrefs(v)).toEqual(v);
    expect(parseDevPrefs({ botCheck: 'ban', botCheckMinDecisions: 0, botCheckFastShare: 2, botCheckMaxSpread: -1 })).toEqual({});
  });
});

describe('サーバー：対戦のあとにログへ残す（数えるだけ）', () => {
  const play = async (cfg: Partial<typeof P> = {}) => {
    const env = new TestEnv('7070', 3, cfg);
    const host = env.client(10_000, 30);
    await host.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    host.c.addBot('weak');
    env.sim.runUntil(env.sim.now + 300);
    host.c.start();
    // テスト用の自動操作（前のゲートを通った直後に正解へ動く＝bot そのもの）
    autoPlay(env, host, () => false);
    for (let i = 0; i < 60 && host.c.room?.state !== 'result'; i++) env.sim.runUntil(env.sim.now + 10_000);
    expect(host.c.room?.state).toBe('result');
    return { env };
  };

  it("人の席ごとに1行「botcheck {...}」。CPU の席は調べない。結果は本人にも相手にも送らない", async () => {
    const { env } = await play();
    const lines = env.logs.filter((s) => s.startsWith('botcheck '));
    expect(lines).toHaveLength(1);
    const o = JSON.parse(lines[0]!.slice('botcheck '.length)) as Record<string, unknown>;
    expect(o).toMatchObject({ room: '7070', ranked: false, seat: 0 });
    expect(typeof o.decisions).toBe('number');
    // テストの自動操作は、前のゲートを通った直後（1フレーム以内）に動くので「早すぎる」の印がつく
    expect(o.flags).toContain('fast');
  }, 60_000);

  it("botCheck 'off' なら調べない", async () => {
    const { env } = await play({ botCheck: 'off' });
    expect(env.logs.filter((s) => s.startsWith('botcheck '))).toEqual([]);
  }, 60_000);
});
