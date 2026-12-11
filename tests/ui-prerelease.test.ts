import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ERROR_TEXT } from '../src/online/protocol.ts';
import { TestEnv } from './online-harness.ts';

/**
 * 公開前の対策①〜④の画面側（2026-12-08 とりまとめの依頼。docs/online-design.md 16.8）：
 * - ランクマッチの待ち画面に Turnstile（human()。受付につなぐたびに新しい答え）
 * - 並べない理由（otherTab・human・tooMany・ticket・version）は端末だけに切り替えず、理由と「もう一度ならぶ」を出して止める
 * - プライベートルームの待合室に、ホストの「締め切る」と「途中から見る：許す／許さない」（既定は許さない）
 * - 入口に locked・watchLate の文
 * - 開発者画面に新しい設定（どれも仮）
 * 通信の動きはオンライン担当の模擬環境（tests/online-harness.ts）を借りる
 */

const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
const online = readFileSync(new URL('../src/ui/online.ts', import.meta.url), 'utf8');
const rankMatch = readFileSync(new URL('../src/ui/rankMatch.ts', import.meta.url), 'utf8');
const turnstile = readFileSync(new URL('../src/ui/turnstile.ts', import.meta.url), 'utf8');
const dev = readFileSync(new URL('../src/ui/dev.ts', import.meta.url), 'utf8');

describe('待合室：締め切る・途中から見る（模擬環境）', () => {
  async function room() {
    const env = new TestEnv('7373', 777);
    const host = env.client(40_000, 30);
    await host.c.createRoom('cat');
    env.sim.runUntil(env.sim.now + 300);
    return { env, host };
  }

  it('ホストが締め切ると新しい人は locked で入れない。開けるとまた入れる', async () => {
    const { env, host } = await room();
    expect(host.c.room!.locked).toBe(false);
    host.c.lock(true);
    env.sim.runUntil(env.sim.now + 300);
    expect(host.c.room!.locked).toBe(true);
    const a = env.client(60_000, 30);
    const errs: string[] = [];
    a.c.on('error', (code) => errs.push(code));
    a.c.joinRoom('7373', 'fox');
    env.sim.runUntil(env.sim.now + 800);
    expect(errs).toContain('locked');
    host.c.lock(false);
    env.sim.runUntil(env.sim.now + 300);
    expect(host.c.room!.locked).toBe(false);
    const b = env.client(70_000, 30);
    b.c.joinRoom('7373', 'pig');
    env.sim.runUntil(env.sim.now + 800);
    expect(b.c.room?.members.length).toBe(2);
  });

  it('途中から見るは既定で許さない。ホストが切り替えると、待合室の全員に room.watchLate が届く', async () => {
    const { env, host } = await room();
    const a = env.client(60_000, 30);
    a.c.joinRoom('7373', 'fox');
    env.sim.runUntil(env.sim.now + 800);
    expect(host.c.room!.watchLate).toBe(false);
    expect(a.c.room!.watchLate).toBe(false);
    host.c.allowWatchLate(true);
    env.sim.runUntil(env.sim.now + 300);
    expect(a.c.room!.watchLate).toBe(true);
  });
});

describe('画面のつなぎ', () => {
  it('文はプロトコルの ERROR_TEXT をそのまま使う（6つの新しいコードに文がある）', () => {
    for (const k of ['otherTab', 'human', 'tooMany', 'locked', 'watchLate', 'ticket'] as const) expect(ERROR_TEXT[k].length).toBeGreaterThan(0);
    expect(app).toContain('const text = code === \'network\' ? NET_ERROR_TEXT : (ERROR_TEXT[code] ?? msg);');
  });

  it('Turnstile：OnlineClient に human を渡す。サイトキーは cfg.turnstileSiteKey、置き場所は待ち画面の #match-human。開発者画面で「確かめない」なら null', () => {
    expect(app).toContain("this.onlineDevPrefs()?.turnstile === 'off' ? Promise.resolve(null) : turnstileToken(c.cfg.turnstileSiteKey, () => document.getElementById('match-human'));");
    expect(app).toContain('new OnlineClient({ base: this.onlineBase, dev: this.onlineClientDev(), human });');
    expect(rankMatch).toContain("p.local ? null : h('div', { class: 'match-human', id: 'match-human', hidden: true })");
    // 答えは1回しか使えない：毎回ウィジェットを描き直し、終わったら消す
    expect(turnstile).toContain("'error-callback': () => finish(null)");
    expect(turnstile).toContain("'expired-callback': () => finish(null)");
    expect(turnstile).toContain('if (id !== null) ts.remove(id);');
    expect(turnstile).toContain('render=explicit');
  });

  it('ランクマッチ：並べない理由がはっきりしているエラーは、理由と「もう一度ならぶ」「タイトルへ」を出して止める（端末だけに切り替えない）', () => {
    expect(app).toContain("const RANK_STOP_ERRORS: readonly string[] = ['otherTab', 'human', 'tooMany', 'ticket', 'version'];");
    expect(app).toMatch(/if \(RANK_STOP_ERRORS\.includes\(code\)\) \{\s*this\.rankMatchError\(text\);\s*return;/);
    expect(app).toContain('renderMatchError(this.elMatch, { text, onRetry: () => this.openRankMatch(), onTitle: () => this.cancelRankMatch() });');
    expect(rankMatch).toContain("id: 'btn-match-retry'");
    expect(rankMatch).toContain("id: 'btn-match-title'");
  });

  it('部屋を作る：回数が多すぎて断られたら tooMany の文', () => {
    expect(app).toContain('e.message === ERROR_TEXT.tooMany ? ERROR_TEXT.tooMany :');
  });

  it('待合室：ホストだけに「締め切る」「途中から見る」のボタン、全員に今の状態。ボタンは client.lock・client.allowWatchLate', () => {
    expect(online).toContain("id: 'btn-room-lock'");
    expect(online).toContain("id: 'btn-room-watchlate'");
    expect(online).toContain("id: 'room-access-note'");
    expect(online).toContain("onclick: () => p.onLock(!r.locked)");
    expect(online).toContain("onclick: () => p.onWatchLate(!r.watchLate)");
    // 切り替えは待合室（スタート前）だけ
    expect(online).toMatch(/p\.isHost && inLobby\s*\?/);
    expect(app).toContain('onLock: (on) => (this.sfx.click(), c.lock(on)),');
    expect(app).toContain('onWatchLate: (on) => (this.sfx.click(), c.allowWatchLate(on)),');
  });

  it('入口：locked・watchLate なら文を出して「観戦席で入る」を消す（途中から見るはスタート前だけ変えられる。ユーザー決定 2026-12-08）', () => {
    expect(app).toContain("if (code === 'playing' && c.mode === 'private' && c.code) this.watchOffer = c.code;");
    expect(app).toContain("if (code === 'locked' || code === 'watchLate') this.watchOffer = null;");
    expect(app).not.toContain('許されたらもう一度押せる');
    expect(app).toMatch(/this\.onlineErr = text;[\s\S]{0,600}if \(this\.state === 'online'\) this\.renderOnline\(\);/);
  });

  it('開発者画面：新しい設定（どれも仮）', () => {
    for (const k of ['inputWindow', 'inputSlackMs', 'inputWindowMinMs', 'watchLateDefault', 'codeFailPerMin', 'codeFailBlockMs', 'ipCreatePerMin', 'ipJoinPerMin', 'ipQueuePerMin', 'turnstile']) {
      expect(dev).toMatch(new RegExp(`'${k}'`));
    }
    expect(dev).toContain("chips('turnstile', 'いつ確かめるか', TURNSTILE_MODES, TURNSTILE_LABEL)");
    expect(dev).toContain("sec('codeFailBlockMs', '超えたら断る長さ', 0, 3600)");
  });
});
