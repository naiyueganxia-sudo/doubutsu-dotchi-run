import { describe, expect, it } from 'vitest';
import { defaultOnlineConfig, ONLINE_PARAM_STATUS, PROTOCOL_VERSION } from '../src/online/config.ts';
import { isRoomCode, parseClientMsg } from '../src/online/protocol.ts';
import { ONLINE_VERSION } from '../src/online/setup.ts';
import { TimeSync } from '../src/online/timeSync.ts';
import { handleRequest, originAllowed, type DurableObjectNamespace } from '../server-online/src/index.ts';
import { MatchRunner } from '../server-online/src/match.ts';
import { RoomCore } from '../server-online/src/room.ts';

describe('通信の形の点検（サーバーはブラウザを信用しない）', () => {
  const ok = (o: unknown) => parseClientMsg(JSON.stringify(o));
  it('正しい形だけ通す', () => {
    expect(ok({ type: 'hello', proto: 1, ver: 'x', animal: 'cat' })).toEqual({ type: 'hello', proto: 1, ver: 'x', animal: 'cat' });
    expect(ok({ type: 'hello', proto: 1, ver: 'x', animal: null, key: 'abcdefgh12' })?.type).toBe('hello');
    expect(ok({ type: 'input', seq: 0, t: 1200, lane: 1 })).toEqual({ type: 'input', seq: 0, t: 1200, lane: 1 });
    expect(ok({ type: 'addBot', bot: { kind: 'cpu', level: 'strong' } })).toEqual({ type: 'addBot', bot: { kind: 'cpu', level: 'strong' } });
    expect(ok({ type: 'start', junk: 1 })).toEqual({ type: 'start' });
  });
  it('おかしな形は null', () => {
    expect(ok({ type: 'hello', proto: 1, ver: 'x', animal: 'dragon' })).toBeNull();
    expect(ok({ type: 'hello', proto: 1, ver: 'x', animal: null, key: 'short' })).toBeNull();
    expect(ok({ type: 'input', seq: 0, t: 1.5, lane: 1 })).toBeNull();
    expect(ok({ type: 'input', seq: -1, t: 1, lane: 1 })).toBeNull();
    expect(ok({ type: 'input', seq: 0, t: 1, lane: 2 })).toBeNull();
    expect(ok({ type: 'addBot', bot: { kind: 'cpu', level: 'god' } })).toBeNull();
    expect(ok({ type: 'nope' })).toBeNull();
    expect(parseClientMsg('{')).toBeNull();
    expect(parseClientMsg(123)).toBeNull();
    expect(parseClientMsg('x'.repeat(3000))).toBeNull();
  });
  it('合言葉は数字 n 桁', () => {
    expect(isRoomCode('0123', 4)).toBe(true);
    expect(isRoomCode('123', 4)).toBe(false);
    expect(isRoomCode('12a4', 4)).toBe(false);
  });
  it('設定値はすべて暫定の状態つき', () => {
    expect(Object.keys(ONLINE_PARAM_STATUS).sort()).toEqual(Object.keys(defaultOnlineConfig()).sort());
  });
});

describe('時刻合わせ', () => {
  it('往復時間が最小の標本のずれを使う', () => {
    const s = new TimeSync(5);
    s.add(1000, 5050, 1100); // rtt 100 → ずれ 4000
    s.add(2000, 6012, 2020); // rtt 20 → ずれ 4002
    s.add(3000, 9000, 3400); // rtt 400（遅い）
    expect(s.rtt).toBe(20);
    expect(s.offset).toBe(4002);
    expect(s.serverTime(10)).toBe(4012);
  });
  it('おかしな標本は捨て、古い標本は覚えておく数を超えたら消す', () => {
    const s = new TimeSync(2);
    s.add(100, 0, 50); // 戻った
    expect(s.ready).toBe(false);
    s.add(0, 100, 10);
    s.add(0, 200, 30);
    s.add(0, 300, 30);
    expect(s.count).toBe(2);
    expect(s.offset).toBe(285);
  });
});

describe('対戦の進行（MatchRunner）', () => {
  const cfg = defaultOnlineConfig();
  const entries = [
    { kind: 'human' as const, animal: null },
    { kind: 'human' as const, animal: null },
  ];
  const START = 10_000;

  it('graceMs 以内に届いた入力は押した時刻どおり、遅れた入力は確定時刻に寄せる', () => {
    const m = new MatchRunner(cfg, 7, entries, START);
    // 対戦の時刻 1000 に押して 100ms 後に届く
    let r = m.input(0, 0, 1000, 1, START + 1100);
    expect(r.adjusts).toEqual([]);
    m.tick(START + 1500);
    expect(m.inputsOf(0)).toEqual([{ t: 1000, lane: 1, seq: 0 }]);
    // 対戦の時刻 2000 に押して 600ms 後に届く（確定時刻 2350 に寄せる）
    r = m.input(1, 0, 2000, 1, START + 2600);
    expect(r.adjusts).toEqual([{ seat: 1, seq: 0, t: 2600 - cfg.graceMs }]);
    expect(m.inputsOf(1)[0]!.t).toBe(2350);
  });

  it('同じ番号の二重送信は無視、未来すぎる時刻は今に寄せる、連打は捨てる', () => {
    const m = new MatchRunner({ ...cfg, maxInputsPerSec: 3 }, 7, entries, START);
    m.input(0, 0, 1000, 1, START + 1000);
    m.input(0, 0, 1000, 1, START + 1000);
    m.tick(START + 2000);
    expect(m.inputsOf(0).length).toBe(1);
    const r = m.input(0, 1, 9000, 0, START + 2000);
    m.tick(START + 2500);
    expect(m.inputsOf(0)[1]).toEqual({ t: 2000, lane: 0, seq: 1 });
    expect(r.adjusts).toEqual([]); // 寄せた知らせは判定のときに出る
    const drops = [2, 3, 4, 5].map((q) => m.input(0, q, 2600 + q * 10, (q % 2) as 0 | 1, START + 2600).adjusts).flat();
    expect(drops.filter((a) => a.t === null).length).toBeGreaterThan(0);
  });

  it('bot の席への入力は受けない', () => {
    const m = new MatchRunner(cfg, 7, [entries[0]!, { kind: 'cpu' }], START);
    m.input(1, 0, 1000, 1, START + 1000);
    m.tick(START + 2000);
    expect(m.inputsOf(1)).toEqual([]);
  });

  it('入力がなくても時計で判定が進み、最後の1人が決まると終わる（再計算と一致）', () => {
    const m = new MatchRunner(cfg, 3, [entries[0]!, { kind: 'cpu', level: 'strong' }], START);
    for (let t = 0; t < 600_000 && !m.isOver(); t += 50) m.tick(START + t);
    expect(m.isOver()).toBe(true);
    expect(m.verified).toBe(true);
    expect(m.pastEvents().some((e) => e.type === 'end')).toBe(true);
  });
});

describe('Worker の入口', () => {
  /** 偽の Durable Object（RoomCore を直接持つ） */
  function fakeNs(used: Set<string> = new Set()) {
    const rooms = new Map<string, RoomCore>();
    const ns: DurableObjectNamespace = {
      idFromName: (name: string) => ({ toString: () => name }),
      get: (id) => ({
        fetch: async (req: Request | string, init?: RequestInit) => {
          const r = typeof req === 'string' ? new Request(req, init) : req;
          const url = new URL(r.url);
          const code = url.searchParams.get('code')!;
          if (url.pathname !== '/reserve') return new Response('ws', { status: 200 });
          if (used.has(code)) return new Response('used', { status: 409 });
          const room = rooms.get(id.toString()) ?? new RoomCore(code, defaultOnlineConfig(), { now: () => 0, randomSeed: () => 1, randomKey: () => 'k0000000000' });
          rooms.set(id.toString(), room);
          const { hostKey } = (await r.json()) as { hostKey: string };
          return new Response(null, { status: room.reserve(hostKey) ? 200 : 409 });
        },
      }),
    };
    return { ns, rooms };
  }

  it('localhost からなら部屋を作れる（合言葉は4桁、ホストの鍵つき）', async () => {
    const { ns, rooms } = fakeNs();
    const res = await handleRequest(new Request('http://127.0.0.1:8795/api/online/rooms', { method: 'POST', headers: { Origin: 'http://localhost:5173' } }), { ROOMS: ns });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
    const body = (await res.json()) as { code: string; hostKey: string };
    expect(isRoomCode(body.code, 4)).toBe(true);
    expect(body.hostKey.length).toBeGreaterThanOrEqual(16);
    expect(rooms.size).toBe(1);
    expect([...rooms.values()][0]!.isFree()).toBe(false);
  });

  it('知らない呼び出し元・WebSocket でないつなぎ方は断る', async () => {
    const { ns } = fakeNs();
    const bad = await handleRequest(new Request('http://x/api/online/rooms', { method: 'POST', headers: { Origin: 'https://evil.example' } }), { ROOMS: ns });
    expect(bad.status).toBe(403);
    const noUp = await handleRequest(new Request('http://x/api/online/rooms/1234/ws', { headers: { Origin: 'http://localhost:5173' } }), { ROOMS: ns });
    expect(noUp.status).toBe(426);
    expect(originAllowed('https://game.example', ['https://game.example'])).toBe(true);
    expect(originAllowed(null, [])).toBe(false);
  });

  it('版の文字列はブラウザとサーバーで同じものを使う', () => {
    expect(ONLINE_VERSION).toMatch(/^r\d+-d\d+-c\d+$/);
    expect(PROTOCOL_VERSION).toBe(3); // 3：シードを送らず、ゲートを少しずつ配る（19章）
  });
});
