import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import type { GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog } from '../src/core/replay.ts';
import { LocalMatchQueue, OnlineRankQueue, type LocalQueueOptions } from '../src/app/rankMatch.ts';
import { courseFactory } from '../src/app/run.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { defaultOnlineConfig } from '../src/online/config.ts';
import { matchNote, seatFeedText } from '../src/ui/rankMatch.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';
import { TestEnv } from './online-harness.ts';

/**
 * ランクマッチの待ち画面で、ゴースト・CPU がだんだん入ってくる演出（ユーザー要望 R-41 2026-12-08「ずっと一人とかだと寂しい」）。
 * - サーバーの待ち行列：room.members に bot も入る。画面は席の ids の増減で「入ってきた」「抜けた」を出す（bot と人は区別しない）
 * - 端末だけの待ち行列：src/online/botFill.ts の同じ計算で席を増やす（入れ替えはない。始まる時刻は今のまま）
 */

const D = defaultOnlineConfig();
const FILL: NonNullable<LocalQueueOptions['botFill']> = {
  rankedBotJoin: D.rankedBotJoin,
  rankedBotFirstMs: D.rankedBotFirstMs,
  rankedBotEndMs: D.rankedBotEndMs,
  rankedBotTiming: D.rankedBotTiming,
  rankedBotClump: D.rankedBotClump,
  rankedBotJitter: D.rankedBotJitter,
  rankedBotCurve: D.rankedBotCurve,
  rankedBotGapMs: D.rankedBotGapMs,
};

function local(o: Partial<LocalQueueOptions> = {}, recs: readonly GhostRecord[] | null = null) {
  return new LocalMatchQueue({ max: 8, waitMs: 120_000, now: 0, wish: 'cat', seed: 7, adoptSeed: false, fetchGhosts: () => Promise.resolve(recs), botFill: FILL, ...o });
}

function record(seed: number, rank: number, animal: string): GhostRecord {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
  playHumanLike(g, HUMANLIKES[rank % HUMANLIKES.length]!, seed, 20 * 60_000);
  const s = g.summary();
  return { id: 100 + rank, rank, animal, score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}

describe('端末だけの待ち行列（LocalMatchQueue）', () => {
  it('1人から始まり、rankedBotFirstMs までは1人。そのあと1人ずつ（rankedBotGapMs 以上あけて）増え、締め切りの rankedBotEndMs 前には8席。減らない', () => {
    const q = local();
    expect(q.status(0).count).toBe(1);
    expect(q.status(FILL.rankedBotFirstMs - 1).count).toBe(1);
    let prev = 1;
    let lastUp = -Infinity;
    for (let t = 0; t <= 120_000; t += 100) {
      const st = q.status(t);
      expect(st.count).toBeGreaterThanOrEqual(prev);
      expect(st.count - prev).toBeLessThanOrEqual(1);
      if (st.count > prev) {
        expect(t - lastUp).toBeGreaterThanOrEqual(FILL.rankedBotGapMs);
        lastUp = t;
      }
      prev = st.count;
      expect(st.ids).toHaveLength(st.count);
      expect(st.animals).toHaveLength(st.count);
      if (t === 30_000) expect(st.count).toBeGreaterThanOrEqual(2); // 「ずっと一人」にならない
      if (t === 120_000 - FILL.rankedBotEndMs + FILL.rankedBotGapMs * 8) expect(st.count).toBe(8);
    }
    expect(prev).toBe(8);
    const st = q.status(120_000);
    expect(st.ids).toEqual(['me', 'bot1', 'bot2', 'bot3', 'bot4', 'bot5', 'bot6', 'bot7']);
    expect(st.me).toBe('me');
  });

  it('席の動物：自分の希望、ゴーストの記録の動物、残りは使っていない動物（重ならない）', async () => {
    const q = local({}, [record(11, 1, 'sheep'), record(22, 2, 'fox')]);
    await Promise.resolve();
    await Promise.resolve();
    for (let t = 0; t < 120_000; t += 500) q.status(t);
    const a = q.status(120_000).animals;
    expect(a.slice(0, 3)).toEqual(['cat', 'sheep', 'fox']);
    expect(new Set(a).size).toBe(8);
  });

  it('rankedBotJoin atEnd・botFill なし（前の作り）：時間まで1人のまま。始まる時刻は変わらない', () => {
    for (const q of [local({ botFill: { ...FILL, rankedBotJoin: 'atEnd' } }), local({ botFill: undefined })]) {
      expect(q.status(100_000).count).toBe(1);
      expect(q.poll(119_999)).toBeNull();
    }
  });

  it('入るタイミング：既定は random（ばらばら）。even（ほぼ一定）と入り方が変わる。どちらも締め切り前に8席', () => {
    expect(FILL.rankedBotTiming).toBe('random');
    const run = (q: LocalMatchQueue) => {
      const ups: number[] = [];
      let prev = 1;
      for (let t = 0; t <= 120_000; t += 100) {
        const c = q.status(t).count;
        if (c > prev) ups.push(t);
        prev = c;
      }
      return { ups, last: prev };
    };
    const r = run(local());
    const e = run(local({ botFill: { ...FILL, rankedBotTiming: 'even' } }));
    expect(r.last).toBe(8);
    expect(e.last).toBe(8);
    expect(r.ups).not.toEqual(e.ups);
    // random：1人目はほぼ rankedBotFirstMs ちょうど
    expect(r.ups[0]).toBeGreaterThanOrEqual(FILL.rankedBotFirstMs);
    expect(r.ups[0]).toBeLessThanOrEqual(FILL.rankedBotFirstMs + 200);
  });

  it('最後の1人（8席目）：既定は締め切りの rankedBotEndMs 前に固定。開発者画面で false にすると固定しない（端末だけでも効く）', () => {
    expect(D.rankedBotLastFixed).toBe(true);
    const fixedAt = 120_000 - FILL.rankedBotEndMs;
    const eighth = (q: LocalMatchQueue) => {
      for (let t = 0; t <= 120_000; t += 100) if (q.status(t).count === 8) return t;
      return null;
    };
    for (const seed of [1, 2, 3, 7, 11]) {
      const t = eighth(local({ seed, botFill: { ...FILL, rankedBotLastFixed: true } }));
      expect(t).not.toBeNull();
      expect(t!).toBeGreaterThanOrEqual(fixedAt);
      expect(t!).toBeLessThanOrEqual(fixedAt + FILL.rankedBotGapMs + 100);
    }
    // 既定（値を入れない）でも固定
    const d = eighth(local({ seed: 7, botFill: { ...FILL, rankedBotLastFixed: undefined } }));
    expect(d!).toBeGreaterThanOrEqual(fixedAt);
    // false：どれかのシードで締め切りの rankedBotEndMs 前より早く8席になる
    const free = [1, 2, 3, 7, 11].map((seed) => eighth(local({ seed, botFill: { ...FILL, rankedBotLastFixed: false } }))!);
    expect(free.some((t) => t < fixedAt)).toBe(true);
  });

  it('シードが同じなら同じ入り方（比べられる）', () => {
    const a = local();
    const b = local();
    const xs: number[] = [];
    const ys: number[] = [];
    for (let t = 0; t <= 120_000; t += 500) {
      xs.push(a.status(t).count);
      ys.push(b.status(t).count);
    }
    expect(xs).toEqual(ys);
  });
});

describe('サーバーの待ち行列（OnlineRankQueue・模擬環境）', () => {
  it('bot が入ると count・ids が増える。me は自分の席の id。空き席があれば、人が来ると席が1つ増える（だれも抜けない）', async () => {
    const recs = [record(11, 1, 'sheep'), record(22, 2, 'cat'), record(33, 3, 'fox')];
    const env = new TestEnv('0000', 777, {}, { ranked: true, ghosts: () => Promise.resolve(recs) });
    const a = env.client(50_000, 30);
    a.c.joinRanked('cat');
    const q = new OnlineRankQueue(a.c, 'cat');
    expect(q.status().phase).toBe('connecting');
    expect(q.status().ids).toEqual(['me']);
    await env.advance(2000);
    const s0 = q.status();
    expect(s0.count).toBe(1);
    expect(s0.me).toBe(a.c.member);
    expect(s0.ids).toEqual([a.c.member]);
    await env.advance(40_000);
    const s1 = q.status();
    expect(s1.count).toBeGreaterThanOrEqual(2);
    expect(s1.count).toBeLessThan(8);
    expect(s1.ids).toHaveLength(s1.count);
    expect(s1.animals).toHaveLength(s1.count);
    // 人が来る：空き席に入る（+1。だれも抜けない）
    const b = env.client(60_000, 30);
    b.c.joinRanked('fox');
    await env.advance(300);
    const s2 = q.status();
    const gone = s1.ids.filter((id) => !s2.ids.includes(id));
    const came = s2.ids.filter((id) => !s1.ids.includes(id));
    expect(gone).toHaveLength(0);
    expect(came).toContain(b.c.member);
    expect(s2.count).toBe(s1.count + came.length);
    expect(seatFeedText([null], gone.length)).toBe('だれかが 入ってきた！');
  }, 60_000);

  it('8席埋まっているときに人が来たら、同じ瞬間に1人抜けて1人入る（合計は8のまま）', async () => {
    const recs = [record(11, 1, 'sheep'), record(22, 2, 'cat'), record(33, 3, 'fox')];
    const env = new TestEnv('0000', 778, {}, { ranked: true, ghosts: () => Promise.resolve(recs) });
    const a = env.client(50_000, 30);
    a.c.joinRanked('cat');
    const q = new OnlineRankQueue(a.c, 'cat');
    await env.advance(2000);
    for (let i = 0; i < 116 && q.status().count < 8; i++) await env.advance(1000);
    const s1 = q.status();
    expect(s1.phase).not.toBe('cancelled');
    expect(s1.count).toBe(8);
    const b = env.client(60_000, 30);
    b.c.joinRanked('fox');
    await env.advance(300);
    const s2 = q.status();
    expect(s2.count).toBe(8);
    const gone = s1.ids.filter((id) => !s2.ids.includes(id));
    const came = s2.ids.filter((id) => !s1.ids.includes(id));
    expect(gone).toHaveLength(1);
    expect(came).toEqual([b.c.member]);
    expect(seatFeedText([null], gone.length)).toBe('入れかわり！ だれかが 入ってきた！');
  }, 60_000);
});

describe('待ち画面（src/ui/rankMatch.ts）', () => {
  const ui = readFileSync(new URL('../src/ui/rankMatch.ts', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
  const dev = readFileSync(new URL('../src/ui/dev.ts', import.meta.url), 'utf8');

  it('お知らせの文（仮）：bot と人を区別しない', () => {
    expect(seatFeedText([], 0)).toBeNull();
    expect(seatFeedText(['sheep'], 0)).toBe('ひつじが 入ってきた！');
    expect(seatFeedText([null], 0)).toBe('だれかが 入ってきた！');
    expect(seatFeedText(['sheep', 'fox'], 0)).toBe('2人 入ってきた！');
    expect(seatFeedText([], 1)).toBe('1人 ぬけました');
    expect(seatFeedText(['fox'], 1)).toBe('入れかわり！ きつねが 入ってきた！');
    for (const t of [seatFeedText(['fox'], 0), seatFeedText([], 1), seatFeedText(['fox'], 1)]) expect(t).not.toMatch(/ゴースト|CPU|bot/);
  });

  it('案内の文：gradual なら「少しずつ席に入ってきます」、端末だけなら入れ替え・延長の話はしない', () => {
    expect(matchNote(true, false)).toContain('少しずつ席に入ってきます');
    expect(matchNote(true, false)).toContain('人が来たら席がふえます');
    expect(matchNote(true, false)).toContain('満席なら入れかわります');
    expect(matchNote(true, true)).not.toContain('入れかわ');
    expect(matchNote(false, false)).toContain('時間になったら、足りない席はゴースト');
  });

  it('ids の増減で、入ってきた席を跳ねさせ（joined）、お知らせと音を出す。つないでいる途中からの最初の1回はお知らせなし。自分の席は me', () => {
    expect(ui).toContain("const first = prevIds === null || prevPhase === 'connecting';");
    expect(ui).toContain('const fresh = new Set(st.ids.filter((id) => !before.has(id) && !(first && id === st.me)));');
    expect(ui).toContain("fresh.has(id) ? ' joined' : ''");
    expect(ui).toContain('const isMe = id !== undefined && id === st.me;');
    expect(ui).toContain("isMe ? ' me' : ''");
    expect(ui).toContain("p.onSeat?.(joined.length > 0 ? 'join' : 'leave');");
    expect(app).toContain("onSeat: (k) => (k === 'join' ? this.sfx.seatJoin() : this.sfx.seatLeave()),");
    expect(app).toContain("gradual: this.rankBotFill().rankedBotJoin === 'gradual',");
    expect(app).toContain('botFill: this.rankBotFill(),');
    expect(css).toContain('.match-seat.joined {');
    expect(css).toContain('.calm .match-seat.joined,');
  });

  it('続けて入るとき（rankedBotGapMs 800ms など）：同じ回の席はずらして跳ねさせ、お知らせは消さずに文だけ変える（点滅させない）', () => {
    const u = ui.replace(/\r\n/g, '\n');
    const c = css.replace(/\r\n/g, '\n');
    expect(u).toContain('SEAT_STAGGER_S * order++');
    expect(u).toContain("const again = now - feedAt < FEED_SHOW_MS;");
    expect(u).toContain("feed.classList.add(again ? 'again' : 'show');");
    expect(c).toContain('animation: seat-pop 0.55s cubic-bezier(0.2, 1.6, 0.4, 1) var(--seat-delay, 0s) both;');
    expect(c).toContain('.match-feed.again {');
    expect(c).toContain('.calm .match-feed.again {');
  });

  it('開発者画面：rankedBot* の11個', () => {
    for (const k of ['rankedBotJoin', 'rankedBotFirstMs', 'rankedBotEndMs', 'rankedBotTiming', 'rankedBotClump', 'rankedBotJitter', 'rankedBotLastFixed', 'rankedBotCurve', 'rankedBotGapMs', 'rankedBotRefillMs', 'rankedBotSwap']) expect(dev).toMatch(new RegExp(`'${k}'`));
    expect(dev).toContain("chips('rankedBotJoin', '入り方', BOT_JOINS)");
    expect(dev).toContain("chips('rankedBotSwap', '人が来たときに抜ける bot', BOT_SWAPS)");
    expect(dev).toContain("chips('rankedBotTiming', '入るタイミング', BOT_TIMINGS)");
    expect(dev).toContain("frac('rankedBotJitter', 'ほぼ一定のときのずらし幅', 0, 1, 0.05)");
    expect(dev).toContain("frac('rankedBotClump',");
    expect(dev).toContain("sec('rankedBotRefillMs',");
    expect(app).toContain("rankedBotTiming: pick('rankedBotTiming'),");
    expect(app).toContain("rankedBotClump: pick('rankedBotClump'),");
    expect(app).toContain("rankedBotLastFixed: pick('rankedBotLastFixed'),");
    expect(dev).toContain("'最後の1人は締め切りの20秒前に固定");
    expect(dev).toContain("onclick: () => set('rankedBotLastFixed', v)");
  });
});
