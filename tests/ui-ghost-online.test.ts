import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import type { GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog } from '../src/core/replay.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { ghostSeats, ghostSummary } from '../src/app/ghostPlay.ts';
import { OnlinePlay } from '../src/app/onlinePlay.ts';
import { courseFactory, makeSpec, prepareRun } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { VersusSession, buildVersus, isGhost, playerName, playerSub, withTag, type RivalEvent } from '../src/app/versusPlay.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';
import { TestEnv } from './online-harness.ts';

/**
 * ゴースト CPU（開発者画面の CPU 対戦）とプライベートルーム（ともだちと）の画面側のつなぎ。
 * ゴーストはコアの src/core/ghost.ts、通信はオンライン担当の src/online（模擬環境 tests/online-harness.ts を借りる）
 */

/** 一般向けの設定で遊んだ記録（ランキングの記録と同じ形） */
function officialRecord(seed: number, rank: number, animal = 'cat'): GhostRecord {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
  playHumanLike(g, HUMANLIKES[0]!, seed, 30 * 60_000);
  const s = g.summary();
  return { id: 1000 + seed, rank, animal, score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}

function versusWith(seed: number, recs: GhostRecord[], n: number) {
  const spec = makeSpec(defaultSettings());
  spec.seed = seed;
  const prep = prepareRun(spec);
  if (!prep.ok) throw new Error('prepare');
  const seats = ghostSeats(recs);
  return { spec, seats, v: buildVersus(spec, prep.course, n, null, seats.entries) };
}

describe('ゴースト（開発者画面の CPU 対戦）', () => {
  it('設定：混ぜるか・人数・案B。初期は 混ぜる・2人・案B OFF（仮値）で、人数は 0〜7 に収める', () => {
    expect(defaultSettings().versusGhost).toEqual({ on: true, count: 2, adoptSeed: false });
    expect(normalizeSettings({ versusGhost: { on: false, count: 99, adoptSeed: true } }).versusGhost).toEqual({ on: false, count: 7, adoptSeed: true });
    expect(normalizeSettings({ versusGhost: 'x' }).versusGhost).toEqual({ on: true, count: 2, adoptSeed: false });
    // ゴーストの設定は条件・自己ベストのキーに入らない
    const s = defaultSettings();
    s.versusGhost = { on: false, count: 5, adoptSeed: true };
    expect(makeSpec(s, 3).bestKey).toBe(makeSpec(defaultSettings(), 3).bestKey);
  });

  it('同じシードなら記録をそのまま再生（案B）、違うシードなら記録のまね（案A）。残りの席は普通の CPU で埋める', () => {
    const rec = officialRecord(4242, 3, 'cat');
    const a = versusWith(rec.seed, [rec], 4);
    expect(a.seats.prepared[0]!.verified).toBe(true);
    expect(a.v.players.map((p) => p.bot)).toEqual([null, 'ghost-replay', 'cpu', 'cpu']);
    expect(a.v.players[1]!.animal).toBe('cat');
    expect(ghostSummary(a.seats.prepared, rec.seed)).toBe('3位：そのまま再生');
    // 記録をそのまま再生した席は、脱落したなら記録と同じゲート数・得点（最後の1人になって勝ったなら、そこまで）
    a.v.advanceTo(30 * 60_000);
    const g = a.v.view().find((p) => p.id === 1)!;
    if (g.state === 'out') expect([g.gates, g.score]).toEqual([rec.gates, rec.score]);
    else expect(g.gates).toBeLessThanOrEqual(rec.gates);

    const b = versusWith(rec.seed + 1, [rec], 3);
    expect(b.v.players.map((p) => p.bot)).toEqual([null, 'ghost-mimic', 'cpu']);
    expect(ghostSummary(b.seats.prepared, rec.seed + 1)).toBe('3位：まね');
  });

  it('記録が壊れていても落ちずに CPU で代用。人数より多いゴーストは入れない', () => {
    const rec = officialRecord(77, 1);
    const bad = { ...rec, id: 9, rank: 9, log: '!!!' };
    const { v, seats } = versusWith(5, [rec, bad, rec], 3);
    expect(v.players).toHaveLength(3);
    expect(v.players.map((p) => p.bot)).toEqual([null, 'ghost-mimic', 'cpu']);
    expect(seats.prepared[1]!.mode).toBe('cpu');
    expect(ghostSummary(seats.prepared, 5)).toContain('9位：CPU で代用');
  });

  it('表示：ゴーストは「◯◯のゴースト」と元の順位、普通の CPU は強さ。自分は「あなた」', () => {
    const rec = officialRecord(31, 2, 'fox');
    const { v } = versusWith(32, [rec, { ...rec, rank: 6, animal: 'frog', log: '!!!' }], 4);
    const [me, gm, gc, cpu] = v.players;
    expect(playerName(me!)).toBe('あなた');
    expect(playerName(gm!)).toBe('きつねのゴースト');
    expect(playerSub(gm!)).toBe('ランキング2位の記録のまね');
    expect(isGhost(gc!)).toBe(true); // 記録が使えず CPU で代用した席も、ゴーストの席だと分かる
    expect(playerSub(gc!)).toMatch(/^ランキング6位（記録が使えず CPU・/);
    expect(isGhost(cpu!)).toBe(false);
    expect(playerSub(cpu!)).toMatch(/^CPU・/);
  });

  it('ゴーストの記録は対戦の準備（開発者画面・結果画面のもう一度）で取り、プレイ中は取らない。取れなければ普通の CPU', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    // 取るのは CPU 対戦の準備と、ランクマッチの待ち行列（openRankMatch。待っているあいだ）の2か所だけ
    expect(app.match(/fetchGhosts\(/g)).toHaveLength(2);
    expect(app.slice(app.indexOf('private openRankMatch'), app.indexOf('private leaveQueue'))).toContain('fetchGhosts: (n, seed) => this.rank.fetchGhosts({ n, seed }),');
    const prep = app.slice(app.indexOf('private async startCpuVersus'), app.indexOf('private start(spec'));
    expect(prep).toContain('this.rank.fetchGhosts({ n: want, seed: spec.seed })');
    expect(prep).toContain('if (token !== this.prepToken) return;');
    expect(prep).toMatch(/if \(g\.adoptSeed\) spec\.seed = recs\[0\]!\.seed >>> 0;/);
    const tick = app.slice(app.indexOf('private tick('), app.indexOf('private handleEvents('));
    expect(tick).not.toMatch(/fetchGhosts|ghostSeats/);
  });
});

describe('プライベートルーム（OnlinePlay：CPU 対戦と同じ形で画面から使う）', () => {
  async function room(n: number) {
    const env = new TestEnv('4321', 2468);
    const cs = Array.from({ length: n }, (_, i) => env.client(40_000 * (i + 1), 30));
    await cs[0]!.c.createRoom('cat');
    env.sim.runUntil(env.sim.now + 300);
    for (let i = 1; i < n; i++) cs[i]!.c.joinRoom('4321', 'rabbit');
    env.sim.runUntil(env.sim.now + 1500);
    return { env, cs };
  }

  it('2人で始めて最後まで：席は session.me、カウントダウンはサーバーの時刻、一時停止・とばしはない。順位は全員で一致', async () => {
    const { env, cs } = await room(2);
    const plays: (OnlinePlay | null)[] = [null, null];
    cs.forEach((tc, i) => tc.c.on('start', (s) => (plays[i] = new OnlinePlay(tc.c, s))));
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 200);
    const [a, b] = plays;
    expect(a && b).toBeTruthy();
    expect(a!.online).toBe(true);
    expect(new Set([a!.me, b!.me])).toEqual(new Set([0, 1]));
    const real = (i: number) => cs[i]!.base + env.sim.now;
    expect(a!.countdownLeft(real(0))).toBeGreaterThan(1000);
    // 走り出す前の入力は受け付けない。一時停止しても時計は止まらない
    expect(a!.press(1, real(0))).toBe(false);
    a!.pause();
    expect(a!.paused).toBe(false);
    expect(a!.skipToEnd()).toBe(false);

    // 画面のループのまね：a は全問正解、b は何もしない
    const events: RivalEvent[][] = [[], []];
    let planned = -1;
    for (let step = 0; step < 20_000 && !(a!.v.isOver() && b!.v.isOver()); step++) {
      env.sim.runUntil(env.sim.now + 16);
      [a!, b!].forEach((p, i) => {
        p.frame(real(i));
        events[i]!.push(...p.drainOthers());
      });
      const g = a!.game;
      if (a!.countdownLeft(real(0)) === 0 && !g.isOver() && planned !== g.nextGate) {
        const ans = g.gate(g.nextGate).answerLane;
        if (ans !== g.mover.target) a!.press(ans, real(0));
        planned = g.nextGate;
      }
    }
    env.sim.runUntil(env.sim.now + 2000);
    expect(a!.v.isOver() && b!.v.isOver()).toBe(true);
    const std = (p: OnlinePlay) => p.v.standings().map((x) => `${x.id}:${x.rank}`);
    expect(std(a!)).toEqual(std(b!));
    expect(a!.v.view()[a!.me]!.rank).toBe(1);
    expect(b!.v.view()[b!.me]!.rank).toBe(2);
    // 相手のできごとにレーンは入らない。終了の知らせは両方に届く
    for (const ev of events.flat()) if (ev.type === 'other') expect(ev).not.toHaveProperty('ev.lane');
    expect(events[0]!.some((e) => e.type === 'end')).toBe(true);
    expect(events[1]!.some((e) => e.type === 'end')).toBe(true);
    // 相手の横位置（docs/online-design.md 13章：判定済みのゲートで通ったレーンが届く。対戦が終わったら全部）。0（左）か 1（右）で、真ん中にはしない
    expect([0, 1]).toContain(a!.v.laneX(a!.me, b!.me));
    expect([0, 1]).toContain(b!.v.laneX(b!.me, a!.me));

    // もう一度（ホスト）→ みんな待合室へ → もう一度始められる
    cs[0]!.c.again();
    env.sim.runUntil(env.sim.now + 300);
    expect(cs[1]!.c.room?.state).toBe('lobby');
    cs[0]!.c.start();
    env.sim.runUntil(env.sim.now + 300);
    expect(plays[1]).not.toBe(b);
    expect(plays[1]!.v.isOver()).toBe(false);
  });

  it('CPU 対戦の VersusSession も同じ形（online=false・countdownLeft=0）', () => {
    const spec = makeSpec(defaultSettings());
    const prep = prepareRun(spec);
    if (!prep.ok) throw new Error('prepare');
    const s = new VersusSession(buildVersus(spec, prep.course, 2, null), 1000);
    expect(s.online).toBe(false);
    expect(s.countdownLeft()).toBe(0);
    expect(s.me).toBe(0);
  });

  it('画面：オンラインは一時停止しない・観戦のとばしを出さない・タイトルの入口は通信先があるときだけ・待合室に「開いたままにしてね」', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    const title = readFileSync(new URL('../src/ui/title.ts', import.meta.url), 'utf8');
    const online = readFileSync(new URL('../src/ui/online.ts', import.meta.url), 'utf8');
    expect(app).toMatch(/private pause\(reason: 'manual' \| 'hidden'\): void \{\s*\/\/[^\n]*\n\s*if \(this\.vs\?\.online\) return;/);
    expect(app).toContain('this.spectBar.setSkip(false);');
    expect(app).toContain("onOnline: this.onlineBase ? () => this.openOnline() : null,");
    expect(title).toContain("p.onOnline ? h('button', { type: 'button', class: 'btn mode-btn', id: 'btn-online'");
    expect(online).toContain("h('p', { class: 'keep-open', id: 'keep-open' }, KEEP_OPEN_NOTE)");
    // 名前入力はない（動物で表す R-16）
    expect(online).not.toMatch(/name=|placeholder: '名前/);
    // 対戦の結果は記録に入れない（finishVersus に記録の処理がない）
    const fv = app.slice(app.indexOf('private finishVersus'), app.indexOf('private handleVersus'));
    for (const w of ['saveRecords', 'localRank', 'this.reg.start', 'addAnswer']) expect(fv).not.toContain(w);
  });
});

describe('プライベートルームの「ホスト」「入室」とひとりでのスタート（ユーザー決定 2026-12-02「プラべはホストと入室に使用」）', () => {
  it('入口のボタンは「ホスト」（部屋をつくる）と「入室」（合言葉で入る）。待合室のホストには「ゴーストを足す」「CPU を足す」', () => {
    const online = readFileSync(new URL('../src/ui/online.ts', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(online).toMatch(/id: 'btn-room-create'[^\n]*\n\s*h\('b', \{\}, 'ホスト'\),\s*h\('small', \{\}, '部屋をつくる/);
    expect(online).toContain("h('h3', {}, '入室', h('small', {}, '（合言葉で入る）')),");
    expect(online).toContain("id: 'btn-room-join', disabled: p.busy, onclick: join }, '入室')");
    expect(online).toMatch(/id: 'btn-room-ghost'[^\n]*onclick: \(\) => p\.onAddGhost\(\) \},\s*'ゴーストを足す'/);
    expect(online).toContain("'CPU を足す'");
    expect(online).toContain('ひとりでも、ゴーストや CPU を足せば すぐスタートできます');
    expect(app).toContain('onAddGhost: () => (this.sfx.click(), c.addGhost()),');
  });

  it('ホストが1人で部屋をつくり、ゴースト・CPU を足して、すぐ始められる（ゴーストの記録が取れれば ghost の席）', async () => {
    const rec = officialRecord(31, 4, 'fox');
    const env = new TestEnv('5555', 2468, {}, { ghosts: async () => [rec] });
    const host = env.client(40_000, 30);
    await host.c.createRoom('cat');
    await env.advance(500);
    expect(host.c.isHost).toBe(true);
    expect(host.c.room?.members).toHaveLength(1);
    host.c.addGhost();
    host.c.addBot();
    await env.advance(1500);
    const ms = host.c.room!.members;
    expect(ms.map((m) => (m.kind === 'bot' ? m.bot?.kind : 'human'))).toEqual(['human', 'ghost', 'cpu']);
    let play: OnlinePlay | null = null;
    host.c.on('start', (s) => (play = new OnlinePlay(host.c, s)));
    host.c.start();
    await env.advance(500);
    expect(play).not.toBeNull();
    const p = play as unknown as OnlinePlay;
    expect(p.v.players).toHaveLength(3);
    // プライベートルームの席の中身はいつも公開：ゴーストの席は記録から（ランキング4位）
    const shown = p.v.view().map((x) => withTag(x, p.tags));
    expect(shown.filter((x) => isGhost(x)).length).toBe(1);
    expect(shown.some((x) => playerSub(x).startsWith('ランキング4位'))).toBe(true);
  });
});

describe('プライベートルームの観戦席（ユーザー「プラべは観戦席も作る(10秒ずらしで)」。docs/online-design.md 15.4）', () => {
  async function watchRoom() {
    const env = new TestEnv('6262', 2468);
    const host = env.client(40_000, 30);
    await host.c.createRoom('cat');
    env.sim.runUntil(env.sim.now + 300);
    host.c.addBot();
    const w = env.client(80_000, 30);
    w.c.joinRoom('6262', 'fox', 'watch');
    env.sim.runUntil(env.sim.now + 1500);
    return { env, host, w };
  }

  it('観戦席で入ると、待合室で走る人と分かれる（走る枠に数えない）。観戦席の画面は席がなく（me -1・view に自分がいない）、入力できない', async () => {
    const { env, host, w } = await watchRoom();
    expect(w.c.role).toBe('watch');
    const ms = host.c.room!.members;
    expect(ms.filter((m) => m.kind === 'bot' || m.role !== 'watch')).toHaveLength(2);
    expect(ms.filter((m) => m.kind !== 'bot' && m.role === 'watch')).toHaveLength(1);
    let play: OnlinePlay | null = null;
    w.c.on('start', (s) => (play = new OnlinePlay(w.c, s)));
    host.c.start();
    env.sim.runUntil(env.sim.now + 300);
    const p = play as unknown as OnlinePlay;
    expect(p.watching).toBe(true);
    expect(p.me).toBe(-1);
    expect(p.v.view()[p.me]).toBeUndefined();
    expect(p.v.players).toHaveLength(2);
    expect(p.press(0, w.base + env.sim.now + 10_000)).toBe(false);
    expect(p.meDone).toBe(true);
  });

  it('ホストが「途中から見る」を許さない（既定）と、対戦中の部屋には観戦席でも入れない（watchLate のエラー）', async () => {
    const { env, host } = await watchRoom();
    expect(host.c.room!.watchLate).toBe(false);
    host.c.start();
    env.sim.runUntil(env.sim.now + 6000);
    const late = env.client(120_000, 30);
    const errs: string[] = [];
    late.c.on('error', (code) => errs.push(code));
    late.c.joinRoom('6262', 'pig', 'watch');
    env.sim.runUntil(env.sim.now + 800);
    expect(errs).toContain('watchLate');
  });

  it('対戦中の部屋には観戦席としてだけ入れる（ホストが「途中から見る」を許したとき）。入るとすぐ対戦の画面（もう始まっているのでカウントダウンなし）', async () => {
    const { env, host } = await watchRoom();
    host.c.allowWatchLate(true); // 2026-12-08 公開前の対策：途中からの観戦はホストの許可が要る（既定は許さない）
    env.sim.runUntil(env.sim.now + 300);
    expect(host.c.room!.watchLate).toBe(true);
    host.c.start();
    env.sim.runUntil(env.sim.now + 6000);
    const late = env.client(120_000, 30);
    const errs: string[] = [];
    late.c.on('error', (code) => errs.push(code));
    late.c.joinRoom('6262', 'pig');
    env.sim.runUntil(env.sim.now + 800);
    expect(errs).toContain('playing');
    const late2 = env.client(130_000, 30);
    let play: OnlinePlay | null = null;
    late2.c.on('start', (s) => (play = new OnlinePlay(late2.c, s)));
    late2.c.joinRoom('6262', 'pig', 'watch');
    env.sim.runUntil(env.sim.now + 800);
    const p = play as unknown as OnlinePlay;
    expect(p).not.toBeNull();
    expect(p.watching).toBe(true);
    expect(p.countdownLeft(late2.base + env.sim.now)).toBeLessThanOrEqual(0);
  });

  it('画面：入口で走る／観戦を選べる、対戦中なら「観戦席で入る」、待合室は走る人と観戦席を分けて切り替えボタン（スタート前だけ）', () => {
    const online = readFileSync(new URL('../src/ui/online.ts', import.meta.url), 'utf8');
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(online).toContain("roleChips(p.role, (r) => p.onRole(r), 'entry-role')");
    expect(online).toContain("id: 'btn-room-watch-join'");
    expect(online).toContain("h('h3', {}, `走る人 ${n} / ${r.maxPlayers}人`)");
    expect(online).toContain("h('h3', {}, `観戦席 ${watchers.length} / ${r.maxWatchers}人`");
    expect(online).toMatch(/const roleSwitch = inLobby\s*\?/);
    expect(app).toContain("if (code === 'playing' && c.mode === 'private' && c.code) this.watchOffer = c.code;");
    expect(app).toContain('this.onlineCode = await nc.createRoom(this.wishAnimal(), this.onlineRole);');
    expect(app).toContain('nc.joinRoom(code, this.wishAnimal(), role);');
  });

  it('画面：観戦席は最初から観戦（自分の HUD・操作なし）、途中からならカウントダウンなし、終わりは勝った人を出す、結果は「観戦席」', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    const ui = readFileSync(new URL('../src/ui/versus.ts', import.meta.url), 'utf8');
    const so = app.slice(app.indexOf('private startOnline'), app.indexOf('// ---- ランクマッチ'));
    expect(so).toContain("this.elHud.classList.toggle('watching', watching);");
    expect(so).toContain("this.elLaneBtns.hidden = watching || this.settings.inputMode !== 'buttons';");
    expect(so).toContain('this.spect = spectateTarget(vs.v.view(), null, 0) ?? vs.v.players[0]?.id ?? 0;');
    // 途中から：遅らせた様子が届いていればすぐ観戦。届く前は「待機中です」（下の「待機中」のテスト）
    expect(so).toMatch(/if \(watching && vs\.countdownLeft\(now\) <= 0 && !this\.watchWaiting\(now\)\) \{\s*this\.state = 'play';/);
    expect(app).toContain("vs.watching === true ? '観戦席' : '観戦中'");
    expect(app).toMatch(/const me = vs\.v\.view\(\)\[vs\.me\];[\s\S]*if \(!me\) \{/);
    expect(ui).toContain('const meV = p.view.find((v) => v.id === p.me) ?? null;');
    expect(ui).toContain("'観戦席', h('small', {}, `（${n}人の対戦を見ました）`)");
    expect(ui).toContain('`ゆうしょう：${winners');
  });

  it('最初から観戦：始めの約10秒（spectateDelayMs）は遅らせた様子がまだ届かず（v.lagging でない）、view は今の様子（走る人と同じ時刻）。届くと10秒前のスタートから流れる', async () => {
    // 2026-12-02 ユーザー「最初から観戦の場合に10秒遅れにならない気がする」の原因の確認：
    // サーバーは spectateDelayMs より前の様子（lag）しか送らないので、届くまでの view は snap（今の様子）になる
    const { env, host, w } = await watchRoom();
    let play: OnlinePlay | null = null;
    w.c.on('start', (s) => (play = new OnlinePlay(w.c, s)));
    host.c.start();
    env.sim.runUntil(env.sim.now + 300);
    const p = play as unknown as OnlinePlay;
    const real = () => w.base + env.sim.now;
    while (p.countdownLeft(real()) > 0) env.sim.runUntil(env.sim.now + 50);
    const maxD = (t: number) => Math.max(...p.v.view(t).map((x) => x.D));
    env.sim.runUntil(env.sim.now + 5000);
    p.frame(real());
    expect(p.v.lagging).toBe(false);
    const liveD = maxD(p.clock.timeF);
    const startD = p.game.positionAt(0);
    expect(liveD).toBeGreaterThan(startD + 0.5); // 今の様子（5秒走ったところ）がそのまま見えてしまう
    env.sim.runUntil(env.sim.now + 7500);
    p.frame(real());
    expect(p.v.lagging).toBe(true);
    // 12.5秒の時点で、見えるのは約2秒の時点（10秒前＋表示の遅れ）：5秒の時点の今の様子より手前
    expect(maxD(p.clock.timeF)).toBeLessThan(liveD);
  });

  it('画面：最初から観戦は、遅らせた様子が届くまで「待機中です」でスタートの位置に止める（カウントダウン・GO! は出さない）。届いたら観戦へ', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../src/ui/styles.css', import.meta.url), 'utf8');
    expect(app).toContain("const WATCH_WAIT_TEXT = '待機中です';");
    // 待つ条件：観戦席・遅らせた様子がまだ（lagging でない）・終わっていない・見え方が 'delayed'。届かないときは打ち切る
    const ww = app.slice(app.indexOf('private watchWaiting'), app.indexOf('private startView'));
    expect(ww).toContain("if (!vs?.online || vs.watching !== true || vs.v.isOver()) return false;");
    // Q-46 ⑤：最初のゲートが届くまでも待つ。遅らせた様子が届いたら待たない
    expect(ww).toContain('if ((vs.gatesReceived ?? 1) === 0) return true;');
    expect(ww).toContain('if (vs.v.lagging === true) return false;');
    expect(ww).toContain("!== 'delayed') return false;");
    expect(ww).toContain('vs.clock.timeF < this.watchDelayMs() + WATCH_WAIT_GRACE_MS');
    // カウントダウン：観戦席は数字・GO! の代わりに「待機中です」と遅れの秒数
    const cd = app.slice(app.indexOf("case 'countdown': {"), app.indexOf("case 'resuming': {"));
    expect(cd).toMatch(/if \(this\.vs\?\.online && this\.vs\.watching === true\) \{[\s\S]*?if \(this\.vs\.countdownLeft\(now\) > 0 \|\| this\.watchWaiting\(now\)\) \{\s*this\.setCountdown\(WATCH_WAIT_TEXT, `\$\{this\.lagSec\(\) \?\? 0\}秒おくれで観戦します`\);\s*return;\s*\}\s*this\.state = 'play';\s*this\.phaseStart = now;\s*this\.setCountdown\(''\);/);
    // 描画：待機中は今の様子を出さず、全員スタートの位置で止める（相手の帯・のこり人数も同じ）
    expect(app).toContain("const hold = vs?.watching === true && this.state === 'countdown';");
    expect(app).toContain('const view = vs ? (hold ? this.startView() : vs.v.view(vt)) : null;');
    expect(app).toContain("still: this.state === 'paused' || this.state === 'ending' || hold,");
    expect(css).toContain('.countdown .cd-wait {');
  });
});
