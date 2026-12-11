import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import type { GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog } from '../src/core/replay.ts';
import { courseFactory } from '../src/app/run.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { botProgress, botSeatTarget, botThresholds } from '../src/online/botFill.ts';
import { defaultOnlineConfig, parseDevPrefs, type DevPrefs, type OnlineConfig } from '../src/online/config.ts';
import type { SeatTag } from '../src/online/protocol.ts';
import type { RoomCore } from '../server-online/src/room.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';
import { TestEnv, type TestClient } from './online-harness.ts';

/**
 * ランクマッチの待ち中に、ゴースト・CPU が1人ずつ入ってくる演出（docs/online-design.md 17章。ユーザーの要望 2026-12-08）。
 * 空いた席があれば人はそこに入って全体が増え、8席埋まっていたときだけ bot と入れ替わる（2026-12-09）。入るタイミングはばらばら（rankedBotTiming random）。
 * 始まる時刻は待ち時間のルールのまま。待ち中も bot は人と同じ見た目（Q-50・O-18）。
 */

function record(seed: number, rank: number, animal: string): GhostRecord {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
  playHumanLike(g, HUMANLIKES[rank % HUMANLIKES.length]!, seed, 20 * 60_000);
  const s = g.summary();
  return { id: 100 + rank, rank, animal, score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}
const RECORDS = [record(11, 1, 'sheep'), record(22, 2, 'cat'), record(33, 3, 'fox')];

function env(cfg: Partial<OnlineConfig> = {}, allowDev = false): TestEnv {
  return new TestEnv('0000', 777, cfg, { ranked: true, ghosts: () => Promise.resolve(RECORDS), allowDev });
}
const room = (e: TestEnv): RoomCore => e.lobby!.list()[0]!;
const seatsOf = (tc: TestClient) => tc.c.room?.members.length ?? 0;

describe('待ち中の bot の予定（botFill.ts）', () => {
  const p = defaultOnlineConfig();
  it("'random'（既定）：しきい値は人数−1個、0..1、小さい順、シードで決まる。1人目はすぐ（最初の約5秒）", () => {
    const a = botThresholds(7, 5, p);
    expect(a).toHaveLength(7);
    expect(a.every((x) => x > 0 && x <= 1)).toBe(true);
    expect([...a].sort((x, y) => x - y)).toEqual(a);
    expect(a[0]!).toBeLessThan(1e-3);
    expect(botThresholds(7, 5, p)).toEqual(a);
    expect(botThresholds(7, 6, p)).not.toEqual(a);
  });
  it("rankedBotLastFixed（既定 true）：最後の1人は毎回 p=1（締め切りの20秒前）。ほかはそれより前（追い越さない）。false なら最後の1人もばらつく", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const a = botThresholds(7, seed, p);
      expect(a[6]).toBe(1);
      expect(a.slice(0, 6).every((x) => x < 1)).toBe(true);
    }
    const free = botThresholds(7, 5, { ...p, rankedBotLastFixed: false });
    expect(free[6]!).toBeLessThan(1);
    // 省くと既定（固定する）
    expect(botThresholds(7, 5, { rankedBotTiming: 'random', rankedBotClump: p.rankedBotClump, rankedBotJitter: 0.6 })).toEqual(botThresholds(7, 5, p));
  });
  it('最後の1人を固定するとき：人が来て bot が少なくて済んでも、最後の1席は p=1 まで bot で埋めない（人で埋まるのは止めない）', () => {
    const th = botThresholds(7, 5, p);
    expect(botSeatTarget(th, 0.999, p, 2)).toBeLessThanOrEqual(7);
    expect(botSeatTarget(th, 0.999, p, 1)).toBeLessThanOrEqual(7);
    expect(botSeatTarget(th, 1, p, 2)).toBeGreaterThanOrEqual(8);
    expect(botSeatTarget(th, 0.5, p, 8)).toBe(8);
    // 固定しないなら、人が2人いると途中で8席に届くことがある（前の作り）
    const free = botThresholds(7, 5, { ...p, rankedBotLastFixed: false });
    expect(botSeatTarget(free, 0.999, { ...p, rankedBotLastFixed: false }, 2)).toBe(9);
  });
  it("'random'：あいだの長さがばらつく（rankedBotClump が小さいほど ばらつきが大きい）。'even' より ばらつく", () => {
    // あいだの長さの変動係数（標準偏差 ÷ 平均）を、たくさんのシードでならす
    const cv = (t: Parameters<typeof botThresholds>[2]) => {
      let sum = 0;
      for (let seed = 1; seed <= 300; seed++) {
        const th = botThresholds(7, seed, t);
        const g = th.slice(1).map((x, i) => x - th[i]!);
        const m = g.reduce((a, b) => a + b, 0) / g.length;
        sum += Math.sqrt(g.reduce((a, b) => a + (b - m) ** 2, 0) / g.length) / m;
      }
      return sum / 300;
    };
    const even = cv({ ...p, rankedBotTiming: 'even' });
    const c1 = cv({ ...p, rankedBotClump: 1 });
    const c03 = cv({ ...p, rankedBotClump: 0.3 });
    const c4 = cv({ ...p, rankedBotClump: 4 });
    expect(even).toBeLessThan(0.5);
    expect(c1).toBeGreaterThan(even * 1.5);
    expect(c03).toBeGreaterThan(c1);
    expect(c4).toBeLessThan(c1);
  });
  it("'even'（前の作り。数だけ渡しても同じ）：しきい値は人数−1個、0..1、小さい順、シードで決まる", () => {
    const a = botThresholds(7, 5, 0.6);
    expect(botThresholds(7, 5, { ...p, rankedBotTiming: 'even', rankedBotJitter: 0.6 })).toEqual(a);
    expect(a).toHaveLength(7);
    expect(a.every((x) => x >= 0 && x <= 1)).toBe(true);
    expect([...a].sort((x, y) => x - y)).toEqual(a);
    expect(botThresholds(7, 5, 0.6)).toEqual(a);
    expect(botThresholds(7, 6, 0.6)).not.toEqual(a);
    expect(botThresholds(7, 5, 0)).toEqual([0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5].map((k) => k / 7));
  });
  it('進み具合：rankedBotFirstMs までは0、締め切りの rankedBotEndMs 前で1。席の目標は1から8まで', () => {
    const th = botThresholds(7, 5, p);
    expect(botProgress(1000 + p.rankedBotFirstMs - 1, 1000, 121_000, p)).toBe(0);
    expect(botProgress(121_000 - p.rankedBotEndMs, 1000, 121_000, p)).toBe(1);
    expect(botSeatTarget(th, 0, p)).toBe(1);
    expect(botSeatTarget(th, 1, p)).toBe(8);
    expect(botSeatTarget(th, 1, { ...p, rankedBotJoin: 'atEnd' })).toBe(0);
    // 人が2人いれば、その分だけ多く（上限は呼ぶ側で切る）
    expect(botSeatTarget(th, 0, p, 2)).toBe(2);
    expect(botSeatTarget(th, 1, p, 2)).toBe(9);
  });
  it('開発者画面の値の点検', () => {
    const v = { rankedBotJoin: 'atEnd', rankedBotSwap: 'first', rankedBotFirstMs: 1000, rankedBotJitter: 0.2, rankedBotCurve: 1.5, rankedBotGapMs: 500, rankedBotEndMs: 0, rankedBotTiming: 'even', rankedBotClump: 0.4, rankedBotRefillMs: 3000, rankedBotLastFixed: false };
    const d: DevPrefs | null = parseDevPrefs(v);
    expect(d).toEqual(v);
    expect(parseDevPrefs({ rankedBotJoin: 'x', rankedBotJitter: 2, rankedBotCurve: 0, rankedBotTiming: 'x', rankedBotClump: 0, rankedBotRefillMs: -1 })).toEqual({});
  });
});

describe('ランクマッチの待ち中に bot が入ってくる（rankedBotJoin gradual・既定）', () => {
  it('1人で待つと、bot が1人ずつ入り、締め切りの20秒前には8席。全部埋まってもすぐには始めず、締め切りで始まる', async () => {
    const e = env();
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(2000);
    expect(seatsOf(a)).toBe(1);
    await e.advance(4000);
    expect(seatsOf(a)).toBe(2); // 最初の1人は約5秒（rankedBotFirstMs）
    const counts: number[] = [];
    for (let t = 0; t < 120; t += 5) {
      await e.advance(5000);
      if (a.c.room?.state === 'lobby') counts.push(seatsOf(a));
    }
    // 増え方：減らない。約101秒（締め切り120秒の20秒前を過ぎた）で8席
    for (let i = 1; i < counts.length; i++) expect(counts[i]! - counts[i - 1]!).toBeGreaterThanOrEqual(0);
    expect(counts[18]!).toBe(8);
    expect(a.c.session).not.toBeNull(); // 締め切りで始まった
    expect(a.c.session!.match.players.length).toBe(8);
  }, 60_000);

  it('待ち中も bot は人と同じ見た目（kind human・bot なし・つながっている）。ゴーストは記録の動物で入る', async () => {
    const e = env();
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(101_000); // 締め切り20秒前を過ぎた（8席。まだ始まらない）
    const ms = a.c.room!.members;
    expect(ms.length).toBe(8);
    expect(ms.every((m) => m.kind === 'human' && m.bot === null && m.online)).toBe(true);
    // サーバーの中では、最初の3人がゴースト（記録の数）、残りは CPU
    const info = (room(e) as unknown as { members: { kind: string; fill?: number | null; animal: string | null }[] }).members.filter((m) => m.kind === 'bot');
    expect(info.slice(0, 3).map((m) => m.fill)).toEqual([0, 1, 2]);
    expect(info.slice(0, 3).map((m) => m.animal)).toEqual(['sheep', 'cat', 'fox']);
    expect(info.slice(3).every((m) => m.fill === null && m.animal !== null)).toBe(true);
  }, 60_000);

  it('空いた席があれば、人はそこに入って全体が1人増える（bot は抜けない）。そのあとも bot は入り続け、締め切りの20秒前には8席。始まると、待ち中に決めたゴースト・CPU のまま走る', async () => {
    const e = env();
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(30_000);
    const before = a.c.room!.members.map((m) => m.id);
    expect(before.length).toBeGreaterThanOrEqual(2);
    expect(before.length).toBeLessThan(8);
    const b = e.client(90_000, 30);
    b.c.joinRanked('panda');
    await e.advance(300);
    const after = a.c.room!.members.map((m) => m.id);
    expect(after).toEqual([...before, b.c.member]); // 誰も抜けず、1人増えた
    expect(room(e).humanCount()).toBe(2);
    const counts: number[] = [];
    for (let t = 0; t < 70; t += 5) {
      await e.advance(5000);
      counts.push(seatsOf(a));
    }
    for (let i = 1; i < counts.length; i++) expect(counts[i]!).toBeGreaterThanOrEqual(counts[i - 1]!);
    expect(counts[counts.length - 1]).toBe(8); // 約100秒
    expect(a.c.room!.state).toBe('lobby');
    await e.advance(25_000);
    expect(a.c.session).not.toBeNull();
    const tags = (room(e) as unknown as { tags: SeatTag[] }).tags;
    expect(tags.filter((t) => t.kind === 'human')).toHaveLength(2);
    expect(tags.filter((t) => t.kind === 'ghost')).toHaveLength(3);
    expect(tags.filter((t) => t.kind === 'cpu')).toHaveLength(3);
  }, 60_000);

  it('最後の1人を固定（既定）：早くに人が来ても、bot が8席目を埋めるのは締め切りの20秒前（約100秒）', async () => {
    const e = env();
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(8000);
    const b = e.client(90_000, 30);
    b.c.joinRanked(null);
    await e.advance(90_000); // 約98秒
    expect(seatsOf(a)).toBeLessThanOrEqual(7);
    await e.advance(5000); // 約103秒
    expect(seatsOf(a)).toBe(8);
    expect(a.c.room!.state).toBe('lobby');
  }, 60_000);

  it('bot で8席埋まっていたら、人は最後に入った bot と入れ替わる（席の数は変わらない）', async () => {
    const e = env();
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(105_000);
    const before = a.c.room!.members.map((m) => m.id);
    expect(before).toHaveLength(8);
    const b = e.client(90_000, 30);
    b.c.joinRanked(null);
    await e.advance(300);
    const after = a.c.room!.members.map((m) => m.id);
    expect(after).toHaveLength(8);
    expect(after).toEqual([...before.slice(0, 7), b.c.member]);
  }, 60_000);

  it('bot で8席埋まっていても人は入れる（bot と入れ替わる）。rankedBotSwap first なら最初に入った bot が抜ける', async () => {
    const e = env({ rankedBotSwap: 'first' });
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(105_000);
    expect(seatsOf(a)).toBe(8);
    const firstBot = a.c.room!.members.find((m) => m.id !== a.c.member)!.id;
    const b = e.client(90_000, 30);
    b.c.joinRanked(null);
    await e.advance(1500);
    expect(b.c.status).toBe('open');
    expect(seatsOf(a)).toBe(8);
    expect(a.c.room!.members.map((m) => m.id)).not.toContain(firstBot);
    expect(a.c.room!.state).toBe('lobby'); // 8席でもすぐには始めない
  }, 60_000);

  it('人が抜けたら、空いた席には少しあとで bot が入る（すぐには入れ替わらない）', async () => {
    const e = env();
    const a = e.client(50_000, 30);
    const b = e.client(90_000, 30);
    a.c.joinRanked(null);
    b.c.joinRanked(null);
    await e.advance(60_000);
    const n = seatsOf(a);
    b.c.leave();
    await e.advance(500);
    expect(seatsOf(a)).toBe(n - 1);
    await e.advance(e.cfg.rankedBotRefillMs - 1000);
    expect(seatsOf(a)).toBe(n - 1); // すぐには入れ替わらない
    await e.advance(2000);
    expect(seatsOf(a)).toBeGreaterThanOrEqual(n);
  }, 60_000);

  it("rankedBotDisplay 'always' なら、待ち中も bot と分かる形で送る", async () => {
    const e = env({ rankedBotDisplay: 'always' });
    const a = e.client(50_000, 30);
    a.c.joinRanked(null);
    await e.advance(40_000);
    const bots = a.c.room!.members.filter((m) => m.kind === 'bot');
    expect(bots.length).toBeGreaterThanOrEqual(2);
    expect(bots[0]!.bot).toEqual({ kind: 'ghost' });
  }, 60_000);

  it('プライベートルームには自動では入らない（bot はホストが足す。ユーザー「プライベートルームについては、ホストが設定する」）', async () => {
    const e = new TestEnv('4646', 5);
    const host = e.client(10_000, 30);
    await host.c.createRoom(null);
    e.sim.runUntil(e.sim.now + 60_000);
    expect(host.c.room!.members.map((m) => m.kind)).toEqual(['human']);
    host.c.addBot('weak');
    e.sim.runUntil(e.sim.now + 300);
    expect(host.c.room!.members.map((m) => m.kind)).toEqual(['human', 'bot']); // ホストが足した bot は bot と分かる形のまま
    const g = e.client(20_000, 30);
    g.c.joinRoom('4646', null);
    e.sim.runUntil(e.sim.now + 500);
    expect(host.c.room!.members.map((m) => m.kind)).toEqual(['human', 'bot', 'human']); // 人が来ても入れ替わらない
  });

  it("開発者画面の値（最初の人）で rankedBotTiming 'even' にすると、前の作りの予定（同じシードなら同じ入り方）", async () => {
    const times = async (dev: DevPrefs) => {
      const e = env({}, true);
      const a = e.client(50_000, 30, dev);
      a.c.joinRanked(null);
      const out: number[] = [];
      let n = 1;
      for (let t = 0; t < 100_000; t += 500) {
        await e.advance(500);
        if (seatsOf(a) > n) {
          n = seatsOf(a);
          out.push(t);
        }
      }
      return out;
    };
    const even = await times({ rankedBotTiming: 'even' });
    expect(even).toHaveLength(7);
    expect(await times({ rankedBotTiming: 'even' })).toEqual(even);
    const rnd = await times({});
    expect(rnd).not.toEqual(even);
  }, 60_000);

  it("開発者画面の値（最初の人）で 'atEnd' にすると、前の作り（待ち中は人だけ）", async () => {
    const e = env({}, true);
    const a = e.client(50_000, 30, { rankedBotJoin: 'atEnd' });
    a.c.joinRanked(null);
    await e.advance(100_000);
    expect(seatsOf(a)).toBe(1);
    await e.advance(25_000);
    expect(a.c.session?.match.players.length).toBe(8);
  }, 60_000);
});
