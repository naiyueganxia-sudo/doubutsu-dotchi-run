import { describe, expect, it } from 'vitest';
import { replayVersus } from '../src/core/versus.ts';
import { onlineVersusSetup } from '../src/online/setup.ts';
import type { OnlineVersusSession } from '../src/online/session.ts';
import type { ErrorCode, RoomInfo } from '../src/online/protocol.ts';
import { autoPlay, TestEnv, type TestClient } from './online-harness.ts';

/** 部屋を作り、ほかの人が入るまで進める */
async function makeRoom(env: TestEnv, n: number, opts: { latency?: number[]; base?: number[] } = {}): Promise<TestClient[]> {
  const cs: TestClient[] = [];
  for (let i = 0; i < n; i++) cs.push(env.client(opts.base?.[i] ?? 50_000 * (i + 1), opts.latency?.[i] ?? 30));
  await cs[0]!.c.createRoom('cat');
  env.sim.runUntil(env.sim.now + 300);
  for (let i = 1; i < n; i++) cs[i]!.c.joinRoom(env.room.code, i === 1 ? 'cat' : null);
  env.sim.runUntil(env.sim.now + 1500); // 時刻合わせの ping も済ませる
  return cs;
}

function errors(tc: TestClient): string[] {
  const out: string[] = [];
  tc.c.on('error', (code: ErrorCode | 'network') => out.push(code));
  return out;
}

describe('待合室', () => {
  it('作った人がホスト、合言葉で入った人は参加者。動物の希望は重複してよい', async () => {
    const env = new TestEnv();
    const [a, b] = await makeRoom(env, 2);
    const room = a!.c.room as RoomInfo;
    expect(room.state).toBe('lobby');
    expect(room.members.map((m) => m.animal)).toEqual(['cat', 'cat']);
    expect(a!.c.isHost).toBe(true);
    expect(b!.c.isHost).toBe(false);
    expect(b!.c.room?.members.length).toBe(2);
    expect(a!.c.sync.ready).toBe(true);
  });

  it('ホストだけが bot を足して始められる', async () => {
    const env = new TestEnv();
    const [a, b] = await makeRoom(env, 2);
    const eb = errors(b!);
    const ea = errors(a!);
    b!.c.addBot();
    b!.c.start();
    b!.c.addGhost();
    env.sim.runUntil(env.sim.now + 200);
    expect(eb).toEqual(['notHost', 'notHost', 'notHost']);
    expect(ea).toEqual([]);
    a!.c.addBot('strong');
    env.sim.runUntil(env.sim.now + 200);
    expect(b!.c.room?.members.map((m) => m.kind)).toEqual(['human', 'human', 'bot']);
    const bot = a!.c.room!.members[2]!;
    a!.c.removeBot(bot.id);
    env.sim.runUntil(env.sim.now + 200);
    expect(a!.c.room?.members.length).toBe(2);
  });

  it('1人では始められない（bot を足せば始められる）', async () => {
    const env = new TestEnv();
    const [a] = await makeRoom(env, 1);
    const ea = errors(a!);
    a!.c.start();
    env.sim.runUntil(env.sim.now + 200);
    expect(ea).toEqual(['tooFew']);
    a!.c.addBot();
    a!.c.start();
    env.sim.runUntil(env.sim.now + 200);
    expect(a!.c.room?.state).toBe('playing');
    expect(a!.c.session).not.toBeNull();
  });

  it('ない部屋・満員・対戦中・版違いは入れない', async () => {
    const empty = new TestEnv('5555');
    const x = empty.client(0, 20);
    const ex = errors(x);
    x.c.joinRoom('5555', null);
    empty.sim.runUntil(500);
    expect(ex).toEqual(['notFound']);
    expect(x.c.status).toBe('closed');

    const env = new TestEnv('1234', 1, { maxPlayers: 2 });
    await makeRoom(env, 2);
    const c = env.client(0, 20);
    const ec = errors(c);
    c.c.joinRoom('1234', null);
    env.sim.runUntil(env.sim.now + 500);
    expect(ec).toEqual(['full']);

    // 版違い：hello を直接送る
    const sent: string[] = [];
    env.room.message({ send: (s) => sent.push(s), close: () => {} }, JSON.stringify({ type: 'hello', proto: 1, ver: 'old', animal: null }));
    expect(JSON.parse(sent[0]!).code).toBe('version');
  });

  it('対戦中は新しく入れない', async () => {
    const env = new TestEnv();
    const [a] = await makeRoom(env, 2);
    a!.c.start();
    env.sim.runUntil(env.sim.now + 200);
    const c = env.client(0, 20);
    const ec = errors(c);
    c.c.joinRoom(env.room.code, null);
    env.sim.runUntil(env.sim.now + 500);
    expect(ec).toEqual(['playing']);
  });

  it('待合室でホストが抜けたら、次に入った人がホストになる', async () => {
    const env = new TestEnv();
    const [a, b] = await makeRoom(env, 3);
    a!.c.leave();
    env.sim.runUntil(env.sim.now + 200);
    expect(b!.c.room?.members.length).toBe(2);
    expect(b!.c.isHost).toBe(true);
  });

  it('全員抜けたら部屋は閉じて合言葉が空く', async () => {
    const env = new TestEnv();
    const [a, b] = await makeRoom(env, 2);
    a!.c.leave();
    b!.c.leave();
    env.sim.runUntil(env.sim.now + 500);
    expect(env.room.closed).toBe(true);
    expect(env.room.isFree()).toBe(true);
  });
});

/** 対戦を最後まで走らせる。missFrom[i] = 席 i がわざと間違え始めるゲート */
async function playMatch(env: TestEnv, n: number, missFrom: number[], opts: { latency?: number[]; bots?: number } = {}) {
  const cs = await makeRoom(env, n, { latency: opts.latency });
  for (let k = 0; k < (opts.bots ?? 0); k++) cs[0]!.c.addBot('weak');
  env.sim.runUntil(env.sim.now + 200);
  const ends: OnlineVersusSession[] = [];
  cs.forEach((tc) => tc.c.on('end', (s) => ends.push(s)));
  cs.forEach((tc, i) => autoPlay(env, tc, (g) => g >= missFrom[i]!));
  cs[0]!.c.start();
  for (let k = 0; k < 400 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
  env.sim.runUntil(env.sim.now + 1000);
  return { cs, ends };
}

describe('対戦', () => {
  it('2人が同じ部屋で走り、全員の画面とサーバーの順位が一致する。記録から再計算しても同じ', async () => {
    const env = new TestEnv('1234', 777);
    const { cs, ends } = await playMatch(env, 2, [12, 30]);
    expect(env.room.state).toBe('result');
    const mt = env.room.match!;
    expect(mt.v.isOver()).toBe(true);
    expect(mt.verified).toBe(true);
    expect(env.logs.filter((l) => l.includes('合わない'))).toEqual([]);
    const server = mt.v.standings();
    expect(server[0]!.id).toBe(1); // 後で間違え始めた人が勝つ
    expect(ends.length).toBe(2);
    for (const tc of cs) {
      const s = tc.c.session!;
      expect(s.v.isOver()).toBe(true);
      expect(s.v.standings()).toEqual(server);
      expect(s.v.winners()).toEqual([1]);
      // 自分の走りの予測はサーバーと同じ（遅延が graceMs より小さいので作り直しなし）
      expect(s.rebuilds).toBe(1); // 終了時の1回だけ
      const me = s.v.view()[s.me]!;
      const sv = mt.v.view()[s.me]!;
      expect(me.score).toBe(sv.score);
      expect(me.gates).toBe(sv.gates);
      expect(me.rank).toBe(sv.rank);
    }
    // 再計算（サーバーの記録だけから）
    const logs = [0, 1].map((p) => ({ player: p, inputs: mt.inputsOf(p).map(({ t, lane }) => ({ t, lane })) }));
    const r = replayVersus(onlineVersusSetup(777, mt.entries), logs, mt.v.endedAt!);
    expect(r.standings()).toEqual(server);
  });

  it('3人＋bot。相手の正誤・脱落は届くが、相手の判定イベントにレーンは入らない', async () => {
    const env = new TestEnv('1234', 4242);
    const seen: string[] = [];
    const cs = await makeRoom(env, 3);
    cs[0]!.c.addBot('weak');
    env.sim.runUntil(env.sim.now + 200);
    // 届いたメッセージを調べる
    const ws = cs[2]!.sockets[0]!;
    const orig = ws.onmessage!;
    ws.onmessage = (ev) => {
      seen.push(String(ev.data));
      orig(ev);
    };
    cs.forEach((tc, i) => autoPlay(env, tc, (g) => g >= [8, 15, 40][i]!));
    cs[0]!.c.start();
    for (let k = 0; k < 400 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    expect(env.room.match!.verified).toBe(true);
    // 配るゲート（start・gates）は答えつき（Q-46 ⑤・19章。見える少し前のぶんだけ）。それ以外のメッセージに答え・レーンが入らないことを見る
    const all = seen.filter((m) => !/^\{"type":"(start|gates)"/.test(m)).join('\n');
    expect(seen.some((m) => m.startsWith('{"type":"gates"'))).toBe(true);
    expect(all).toContain('"type":"ev"');
    expect(all).toContain('"correct":false');
    expect(all).not.toContain('answerLane');
    expect(all).not.toContain('"lane"');
    expect(all).not.toContain('moveLate');
    const s = cs[2]!.c.session!;
    // 相手の横位置は、判定済みのゲートで通ったレーンから作る（O-07。対戦が終わったら最後のレーン）
    const x0 = s.v.laneX(s.me, 0)!;
    expect(x0 === 0 || x0 === 1).toBe(true);
    expect(s.v.standings().length).toBe(4);
    expect(s.v.players.map((p) => p.kind)).toEqual(['human', 'human', 'human', 'cpu']);
    // 動物は重複なし（cat を2人が希望）
    const animals = s.v.players.map((p) => p.animal);
    expect(new Set(animals).size).toBe(4);
  });

  it('入力が遅れて届くと（遅延 > graceMs）サーバーが時刻を寄せ、本人の予測を作り直す。結果はサーバーと一致', async () => {
    const env = new TestEnv('1234', 99);
    const { cs } = await playMatch(env, 2, [20, 25], { latency: [30, 400] });
    const mt = env.room.match!;
    expect(mt.verified).toBe(true);
    const slow = cs[1]!.c.session!;
    expect(slow.rebuilds).toBeGreaterThan(1);
    const sv = mt.v.view()[1]!;
    expect(slow.v.view()[1]!.score).toBe(sv.score);
    expect(slow.v.standings()).toEqual(mt.v.standings());
  });

  it('時計の基準が端末ごとに違っても（performance.now のずれ）同じ時刻で走る', async () => {
    const env = new TestEnv('1234', 5);
    const cs = await makeRoom(env, 2, { base: [123_456, 9_999_999] });
    const off0 = cs[0]!.c.sync.offset;
    const off1 = cs[1]!.c.sync.offset;
    // サーバーの時計 = 1_000_000 + sim.now、ブラウザの時計 = base + sim.now
    expect(Math.abs(off0 - (1_000_000 - 123_456))).toBeLessThanOrEqual(1);
    expect(Math.abs(off1 - (1_000_000 - 9_999_999))).toBeLessThanOrEqual(1);
  });

  it('対戦中に切れても、つなぎ直すと同じ席に戻り、受け付け済みの入力で作り直して走り続ける', async () => {
    const env = new TestEnv('1234', 2024);
    const cs = await makeRoom(env, 2);
    cs.forEach((tc, i) => autoPlay(env, tc, (g) => g >= [25, 40][i]!));
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 12_000);
    const before = cs[1]!.c.session!;
    const gatesBefore = before.game.nextGate;
    env.dropSocket(cs[1]!);
    env.sim.runUntil(env.sim.now + 3000);
    expect(cs[1]!.c.status).toBe('open');
    expect(cs[1]!.c.member).toBe(1);
    const after = cs[1]!.c.session!;
    expect(after).toBe(before); // 同じ対戦なので同じ session を続ける
    expect(after.game.nextGate).toBeGreaterThan(gatesBefore);
    for (let k = 0; k < 400 && env.room.state !== 'result'; k++) env.sim.runUntil(env.sim.now + 1000);
    const mt = env.room.match!;
    expect(mt.verified).toBe(true);
    expect(after.v.standings()).toEqual(mt.v.standings());
  });

  it('結果からホストの「もう一度」で同じメンバーの待合室へ。もう一度始められる', async () => {
    const env = new TestEnv('1234', 31);
    const { cs } = await playMatch(env, 2, [5, 9]);
    expect(env.room.state).toBe('result');
    cs[0]!.c.again();
    env.sim.runUntil(env.sim.now + 300);
    expect(cs[1]!.c.room?.state).toBe('lobby');
    expect(cs[1]!.c.session).toBeNull();
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 300);
    expect(cs[1]!.c.session?.v.isOver()).toBe(false);
  });

  it('開始前（カウントダウン中）の入力は受け付けない', async () => {
    const env = new TestEnv();
    const cs = await makeRoom(env, 2);
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 300);
    const s = cs[0]!.c.session!;
    const real = cs[0]!.base + env.sim.now;
    expect(s.countdownLeft(real)).toBeGreaterThan(2000);
    expect(s.press(1, real)).toBe(false);
  });
});
