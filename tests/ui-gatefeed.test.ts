import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OnlinePlay } from '../src/app/onlinePlay.ts';
import { defaultOnlineConfig, parseDevPrefs } from '../src/online/config.ts';

/** Q-46 ⑤（対戦中はシードを送らず、少し先のゲートだけ配る。docs/online-design.md 19.5）の画面側 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

type FakeSession = { match: { id: string; startAt: number }; courseSeed: number | null; waiting: boolean; gatesReceived: number; me: number };
const sess = (id: string, extra: Partial<FakeSession> = {}): FakeSession => ({ match: { id, startAt: 1000 }, courseSeed: null, waiting: false, gatesReceived: 3, me: 0, ...extra });

describe('OnlinePlay（つなぎ）', () => {
  it('同じ対戦かは match.id で見分ける（作り直した session に乗りかえる。違う対戦には乗りかえない）', () => {
    const a = sess('m1');
    const client = { session: a as unknown, status: 'open' };
    const p = new OnlinePlay(client as never, a as never);
    const b = sess('m1', { me: 2 });
    client.session = b;
    expect(p.me).toBe(2);
    client.session = sess('m2', { me: 5 });
    expect(p.me).toBe(2);
  });

  it('シードは対戦が終わって courseSeed が届くまで null。待ち・つなぎ直し・届いた数を出す', () => {
    const a = sess('m1');
    const client = { session: a as unknown, status: 'open' };
    const p = new OnlinePlay(client as never, a as never);
    expect(p.seed).toBeNull();
    expect(p.waiting).toBe(false);
    expect(p.reconnecting).toBe(false);
    expect(p.gatesReceived).toBe(3);
    a.waiting = true;
    a.courseSeed = 12345;
    client.status = 'reconnecting';
    expect([p.waiting, p.seed, p.reconnecting]).toEqual([true, 12345, true]);
  });
});

describe('app：届いたゲートだけ描く・待つあいだの表示', () => {
  const app = read('src/app/app.ts');
  it('spec.seed は対戦中は 0、終わって courseSeed が届いたら入れる', () => {
    expect(app).toContain('spec.seed = vs.seed ?? 0;');
    expect(app).toContain('if (seed !== null && this.spec.seed !== seed) this.spec.seed = seed;');
    expect(app).not.toMatch(/spec\.seed = vs\.seed;/);
  });
  it('先読み・ジャンルの切り替えは hasGate を見る。走る位置は heldTime', () => {
    expect(app).toContain('if (g.hasGate(ahead)) g.gate(ahead);');
    expect(app).toContain('if (g.hasGate(gi)) r.palette.setGenre(g.gate(gi).meta.genre);');
    expect(app).toContain('if (g.hasGate(wi)) r.palette.setGenre(g.gate(wi).meta.genre);');
    expect(app).toContain('if (vs.game.hasGate(0)) this.renderer.palette.setGenre(vs.game.gate(0).meta.genre, true);');
    expect(app).toContain('const t = g.isOver() ? g.now : g.heldTime(s.clock.timeF);');
  });
  it('描画で届いていないゲートは renderer が描かない（gateAt が投げたら飛ばす）', () => {
    const r = read('src/render/renderer.ts');
    expect(r).toContain('g = sc.gateAt(i);\n    } catch {\n      return;');
  });
  it('待っているあいだ・つなぎ直しは同じ案内。観戦席は最初のゲートが届くまで「待機中です」', () => {
    expect(app).toContain('if (vs.waiting === true || (vs.reconnecting === true && !vs.v.isOver())) this.setCountdown(NET_WAIT_TEXT, NET_WAIT_SUB);');
    expect(app).toContain('if ((vs.gatesReceived ?? 1) === 0) return true;');
  });
});

describe('開発者画面：gateLead', () => {
  it('「通信の対戦」の欄に 0〜10（既定 2）。prefs で送る', () => {
    expect(read('src/ui/dev.ts')).toContain("num('gateLead', ");
    expect(defaultOnlineConfig().gateLead).toBe(2);
    expect(parseDevPrefs({ gateLead: 0 })).toEqual({ gateLead: 0 });
    expect(parseDevPrefs({ gateLead: 10 })).toEqual({ gateLead: 10 });
  });
});
