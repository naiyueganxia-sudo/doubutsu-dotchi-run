import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RULE_VERSION } from '../src/core/config.ts';
import type { GhostRecord } from '../src/core/ghost.ts';
import { createGame, encodeLog } from '../src/core/replay.ts';
import { COURSE_CONFIG_VERSION } from '../src/course/index.ts';
import { DATA_VERSION } from '../src/data/index.ts';
import { rankingSetup } from '../src/net/rankingTarget.ts';
import { LocalMatchQueue, OnlineRankQueue } from '../src/app/rankMatch.ts';
import { OnlinePlay } from '../src/app/onlinePlay.ts';
import { withTag } from '../src/app/versusPlay.ts';
import { defaultOnlineConfig } from '../src/online/config.ts';
import { TestEnv } from './online-harness.ts';
import { courseFactory, makeSpec, prepareRun } from '../src/app/run.ts';
import { RANK_MATCH_PLAYERS, defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { buildVersus, playerName, playerSub } from '../src/app/versusPlay.ts';
import { HUMANLIKES, playHumanLike } from '../sim/humanlike.ts';

/**
 * タイトルの3つの入口（通常・ランクマッチ・プライベートルーム）とランクマッチの待ち（ユーザー決定 2026-12-01：8人・足りない席はゴースト・段位なし）。
 * サーバーの待ち行列は OnlineRankQueue（オンライン担当の OnlineClient.joinRanked）。通信がつながらないときは この端末だけの LocalMatchQueue。
 * 待ち時間・見せ方はサーバーの値が正（とりまとめ決定 2026-12-01）
 */

function officialRecord(seed: number, rank: number, animal = 'cat'): GhostRecord {
  const { cfg, courseCfg } = rankingSetup();
  const g = createGame({ seed, cfg, makeCourse: courseFactory(courseCfg) });
  playHumanLike(g, HUMANLIKES[0]!, seed, 30 * 60_000);
  const s = g.summary();
  return { id: 2000 + seed, rank, animal, score: s.score, gates: s.gates, seed, log: encodeLog(g.inputs)!, ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION } };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('設定（ゴーストの見せ方は開発者画面の CPU 対戦だけ・待ち時間はサーバーの値）', () => {
  it('ghostLook の既定は「人と同じ」（暫定）。画面側に待ち時間の設定は持たない（以前の rankWaitSec は読み捨てる）。条件・自己ベストのキーに入らない', () => {
    const d = defaultSettings();
    expect(d.ghostLook).toBe('plain');
    expect(d).not.toHaveProperty('rankWaitSec');
    expect(normalizeSettings({ rankWaitSec: 40 })).not.toHaveProperty('rankWaitSec');
    expect(RANK_MATCH_PLAYERS).toBe(8);
    expect(normalizeSettings({ ghostLook: 'marked' }).ghostLook).toBe('marked');
    expect(normalizeSettings({ ghostLook: 'x' }).ghostLook).toBe('plain');
    const s = defaultSettings();
    s.ghostLook = 'marked';
    expect(makeSpec(s, 3).bestKey).toBe(makeSpec(defaultSettings(), 3).bestKey);
    expect(makeSpec(s, 3).cfg).toEqual(makeSpec(defaultSettings(), 3).cfg);
  });
});

describe('ランクマッチの仮の待ち行列（LocalMatchQueue）', () => {
  it('時間まで待ち（あつまった人は自分だけ）、時間になったら記録をゴーストにして7席を埋める', async () => {
    const recs = [officialRecord(11, 1, 'cat'), officialRecord(12, 2, 'fox')];
    let asked: [number, number] | null = null;
    const q = new LocalMatchQueue({ max: 8, waitMs: 10_000, now: 0, seed: 99, adoptSeed: false, fetchGhosts: async (n, seed) => ((asked = [n, seed]), recs) });
    expect(asked).toEqual([7, 99]);
    await flush();
    expect(q.status(3_000)).toMatchObject({ phase: 'waiting', count: 1, max: 8, leftMs: 7_000, totalMs: 10_000, local: true, reconnecting: false });
    expect(q.poll(9_999)).toBeNull();
    const m = q.poll(10_000)!;
    expect(m.seed).toBe(99);
    expect(m.ghosts).toHaveLength(2);
    expect(m.info).toContain('普通の CPU 5人');
    expect(q.poll(11_000)).toBeNull(); // 1回だけ
    expect(q.status(11_000).phase).toBe('ready');
    // 8人の対戦にすると、ゴースト2人＋普通の CPU 5人
    const spec = makeSpec(defaultSettings());
    spec.seed = m.seed;
    const prep = prepareRun(spec);
    if (!prep.ok) throw new Error('prepare');
    const v = buildVersus(spec, prep.course, RANK_MATCH_PLAYERS, null, m.ghosts);
    expect(v.players.map((p) => p.bot)).toEqual([null, 'ghost-mimic', 'ghost-mimic', 'cpu', 'cpu', 'cpu', 'cpu', 'cpu']);
  });

  it('案B（adoptSeed）なら1人目の記録のシードで対戦し、その1人は記録をそのまま再生', async () => {
    const rec = officialRecord(4243, 5, 'cat');
    const q = new LocalMatchQueue({ max: 8, waitMs: 1000, now: 0, seed: 1, adoptSeed: true, fetchGhosts: async () => [rec] });
    await flush();
    const m = q.poll(1000)!;
    expect(m.seed).toBe(rec.seed);
    expect(m.info).toContain('5位：そのまま再生');
  });

  it('ランキングにつながらない・記録がないときは全員 普通の CPU。記録が届くまでは「ゴーストを呼んでいます」で待つ', async () => {
    const off = new LocalMatchQueue({ max: 8, waitMs: 1000, now: 0, seed: 7, adoptSeed: false, fetchGhosts: async () => null });
    await flush();
    expect(off.poll(1000)).toMatchObject({ seed: 7, ghosts: [] });
    const none = new LocalMatchQueue({ max: 8, waitMs: 1000, now: 0, seed: 7, adoptSeed: false, fetchGhosts: async () => [] });
    await flush();
    expect(none.poll(1000)!.info).toContain('記録がない');
    const broken = new LocalMatchQueue({ max: 8, waitMs: 1000, now: 0, seed: 7, adoptSeed: false, fetchGhosts: () => Promise.reject(new Error('x')) });
    await flush();
    expect(broken.poll(1000)).toMatchObject({ ghosts: [] });

    let resolve: (r: GhostRecord[] | null) => void = () => {};
    const slow = new LocalMatchQueue({ max: 8, waitMs: 1000, now: 0, seed: 7, adoptSeed: false, fetchGhosts: () => new Promise((r) => (resolve = r)) });
    expect(slow.status(2000).phase).toBe('filling');
    expect(slow.poll(2000)).toBeNull();
    resolve(null);
    await flush();
    expect(slow.poll(2100)).not.toBeNull();
  });

  it('キャンセルしたら、記録が届いても対戦を始めない', async () => {
    const q = new LocalMatchQueue({ max: 8, waitMs: 1000, now: 0, seed: 7, adoptSeed: false, fetchGhosts: async () => null });
    q.cancel();
    await flush();
    expect(q.poll(5000)).toBeNull();
    expect(q.status(5000).phase).toBe('cancelled');
  });
});

describe('サーバーの待ち行列（OnlineRankQueue。模擬環境 tests/online-harness.ts の本物の RankedLobby）', () => {
  it('つないでいる間は connecting、入ると人数・残り時間（サーバーの fillAt）・来た人の動物。時間で始まり、席の中身は伏せて届く', async () => {
    const env = new TestEnv('0000', 4321, {}, { ranked: true, ghosts: async () => null });
    const a = env.client(50_000, 30);
    const b = env.client(90_000, 40);
    a.c.joinRanked('cat');
    const qa = new OnlineRankQueue(a.c, 'cat');
    expect(qa.status()).toMatchObject({ phase: 'connecting', count: 1, animals: ['cat'], local: false, totalMs: env.cfg.rankedWaitMs });
    await env.advance(1000);
    b.c.joinRanked('fox');
    await env.advance(1000);
    const st = qa.status();
    expect(st).toMatchObject({ phase: 'waiting', count: 2, max: 8, animals: ['cat', 'fox'], reconnecting: false });
    expect(st.leftMs!).toBeGreaterThan(env.cfg.rankedWaitMs - 2500);
    expect(st.leftMs!).toBeLessThanOrEqual(env.cfg.rankedWaitMs);
    await env.advance(env.cfg.rankedWaitMs);
    expect(qa.status().phase).toBe('ready');
    const s = a.c.session!;
    expect(s.match.players).toHaveLength(8);
    // 画面のつなぎ：伏せている間は tags が null・全員 kind 'human'（名前は動物だけになる）
    const vs = new OnlinePlay(a.c, s);
    expect(vs.tags).toBeNull();
    expect(vs.v.players.every((p) => p.kind === 'human')).toBe(true);
    expect(vs.v.view().map((p) => withTag(p, vs.tags))).toEqual(vs.v.view());
  });

  it('キャンセルは client.leave()（待ち行列から消える）', async () => {
    const env = new TestEnv('0000', 4321, {}, { ranked: true, ghosts: async () => null });
    const a = env.client(50_000, 30);
    a.c.joinRanked(null);
    await env.advance(1000);
    const q = new OnlineRankQueue(a.c, null);
    q.cancel();
    await env.advance(500);
    expect(a.c.status).toBe('closed');
    expect(q.status().phase).toBe('cancelled');
    await env.advance(env.cfg.rankedWaitMs + 2000);
    expect(a.c.session).toBeNull();
  });

  it('端末だけの待ち行列も、待ち時間・見せ方はサーバーと同じ値（src/online/config.ts の既定）を使う', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(defaultOnlineConfig().rankedBotDisplay).toBe('result');
    expect(app).toContain('waitMs: this.onlineDevPrefs()?.rankedWaitMs ?? ONLINE_DEFAULTS.rankedWaitMs,');
    expect(app).toContain('const d = this.onlineDevPrefs()?.rankedBotDisplay ?? ONLINE_DEFAULTS.rankedBotDisplay;');
    expect(app).not.toContain('rankWaitSec');
  });
});

describe('明かされた席の中身（SeatTag）を名前に当てはめる', () => {
  it('伏せて届いた席に tags を当てはめると、ゴースト「ランキング◯位」・CPU の強さが出る。中身の分かる席・人間はそのまま', () => {
    const hidden = (id: number) => ({ id, kind: 'human' as const, animal: 'fox', bot: null, name: null, level: null });
    const tags = [
      { seat: 0, kind: 'human' as const, rank: null, level: null },
      { seat: 1, kind: 'ghost' as const, rank: 2, level: null },
      { seat: 2, kind: 'cpu' as const, rank: null, level: 'strong' as const },
    ];
    expect(withTag(hidden(0), tags)).toEqual(hidden(0));
    const g = withTag(hidden(1), tags);
    expect(playerName(g, 0)).toBe('きつねのゴースト');
    expect(playerSub(g)).toBe('ランキング2位の記録');
    const c = withTag(hidden(2), tags);
    expect(playerName(c, 0)).toBe('きつね');
    expect(playerSub(c)).toContain('CPU');
    expect(withTag(hidden(2), null)).toEqual(hidden(2));
    // もとから名前まで分かる席（プライベートルーム・CPU 対戦）は変えない
    const known = { id: 1, kind: 'cpu' as const, animal: 'cat', bot: 'ghost-mimic' as const, name: 'ランキング1位', level: null };
    expect(withTag(known, tags)).toBe(known);
    // 明かしたあとのサーバーの見え方（bot は入るが名前はない）には、順位の名前だけ補う（方式「まね」はそのまま）
    const afterReveal = { id: 1, kind: 'cpu' as const, animal: 'sheep', bot: 'ghost-mimic' as const, name: null, level: 'normal' as const };
    const r = withTag(afterReveal, tags);
    expect(playerName(r, 0)).toBe('ひつじのゴースト');
    expect(playerSub(r)).toBe('ランキング2位の記録のまね');
    const cpuAfter = { id: 2, kind: 'cpu' as const, animal: 'frog', bot: 'cpu' as const, name: null, level: 'strong' as const };
    expect(withTag(cpuAfter, tags)).toBe(cpuAfter);
  });
});

describe('ゴーストの見せ方（暫定：対戦中は人と同じ、結果画面で明示。ランクマッチ・ルームはサーバーに従う）', () => {
  it('reveal=false なら、ゴースト・CPU も動物の名前だけで説明もなし。reveal=true（結果画面）は「◯◯のゴースト」と元の順位', () => {
    const ghost = { id: 2, kind: 'cpu' as const, animal: 'fox', bot: 'ghost-mimic' as const, name: 'ランキング3位', level: null };
    const cpu = { id: 3, kind: 'cpu' as const, animal: 'cat', bot: 'cpu' as const, name: null, level: 'normal' as const };
    expect(playerName(ghost, 0, false)).toBe('きつね');
    expect(playerSub(ghost, false)).toBe('');
    expect(playerName(cpu, 0, false)).toBe('ねこ');
    expect(playerSub(cpu, false)).toBe('');
    expect(playerName(ghost, 0)).toBe('きつねのゴースト');
    expect(playerSub(ghost)).toBe('ランキング3位の記録のまね');
    expect(playerSub(cpu)).toContain('CPU');
  });

  it('画面：相手の帯・観戦のバー・脱落のお知らせ・結果は botReveal（サーバーが明かした分・開発者画面は ghostLook）と、明かされた中身（shownView・withTag）を使う', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    const ui = readFileSync(new URL('../src/ui/versus.ts', import.meta.url), 'utf8');
    const br = app.slice(app.indexOf('private botReveal'), app.indexOf('private shownView'));
    expect(br).toContain("if (vs.online) return this.vsKind !== 'rank' || vs.tags !== null;");
    expect(br).toContain("return phase === 'result' || this.settings.ghostLook === 'marked';");
    expect(app.match(/this\.rivals\.reset\(.*\);/g)!.every((c) => c.includes("this.shownView(0)") && c.includes("this.botReveal('play')"))).toBe(true);
    expect(app.match(/this\.spectBar\.show\([^;]*\);/g)!.every((c) => c.includes("this.botReveal('play')"))).toBe(true);
    expect(app).toContain("playerName(withTag(p, vs.tags), vs.me, this.botReveal('play'))");
    expect(app).toContain("const base = { view: this.shownView(), standings: vs.v.standings(), me: vs.me, quit, reveal: this.botReveal('result'), final: ranksFinal(vs.v) };");
    expect(ui).toContain("const gr = reveal ? ghostRank(p) : null;");
    expect(ui).toContain("reveal && isGhost(v) ? h('span', { class: 'vs-kind ghost' }, 'ゴースト') : null,");
    expect(ui).toContain("h('small', {}, playerSub(v, reveal)),");
  });
});

describe('タイトルの3つの入口・ランクマッチの流れ（app.ts・ui）', () => {
  const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
  const title = readFileSync(new URL('../src/ui/title.ts', import.meta.url), 'utf8');
  const wait = readFileSync(new URL('../src/ui/rankMatch.ts', import.meta.url), 'utf8');
  it('タイトル：通常・ランクマッチ・プライベートルームを短い説明つきで並べる（CPU 対戦は出さない）', () => {
    for (const w of ["id: 'btn-start'", "h('b', {}, '通常')", "id: 'btn-rank'", "h('b', {}, 'ランクマッチ')", '見知らぬ人と対戦', "id: 'btn-online'", "h('b', {}, 'プライベートルーム')", '知ってる人で対戦']) expect(title).toContain(w);
    expect(title).not.toContain('CPU と対戦');
    expect(app).toContain('onRank: () => this.openRankMatch(),');
  });

  it('待ち画面：人数・8つの席・残り時間・キャンセル。通信がつながらないときは「この端末だけ」と出し、つながっていれば「開いたままにしてね」', () => {
    for (const w of ["id: 'match-count'", "id: 'match-seats'", "id: 'match-left'", "id: 'btn-match-cancel'", '通信がつながらないので、この端末だけで遊びます（ほかの人は来ません）', 'ゴーストを呼んでいます', 'つないでいます', 'KEEP_OPEN_NOTE']) expect(wait).toContain(w);
    expect(app).toMatch(/case 'match':\s*if \(code === 'Escape'\) \{\s*this\.cancelRankMatch\(\);/);
  });

  it('サーバーの待ち行列：通信先があれば joinRanked、待ち中につながらなければ端末だけの待ち行列へ。開始は startOnline（ランクマッチとして）', () => {
    const om = app.slice(app.indexOf('private openRankMatch'), app.indexOf('private leaveQueue'));
    expect(om).toContain('if (this.onlineBase && !offline) {');
    expect(om).toContain('c.joinRanked(this.wishAnimal());');
    expect(om).toContain('q = new OnlineRankQueue(c, this.wishAnimal());');
    expect(app).toMatch(/if \(this\.state === 'match' && c\.mode === 'ranked'\) \{[\s\S]{0,400}toast\(text, 3000\);\s*this\.openRankMatch\(true\);/);
    expect(app).toContain("this.vsKind = c.mode === 'ranked' ? 'rank' : 'private';");
    // ホストの「もう一度」で待合室へもどるのはプライベートルームだけ
    expect(app).toContain("} else if (c.mode === 'private' && this.vs?.online && r.state === 'lobby'");
  });

  it('対戦：一般向けの設定・8人・止められず観戦もとばせない。結果から「もう一度（また待ち行列へ）」とタイトルへ。記録に入れない', () => {
    const tm = app.slice(app.indexOf('private tickMatch'), app.indexOf('// ---- 進行 ----'));
    expect(tm).toContain('dev: { ...this.settings.dev, enabled: false }');
    expect(tm).toContain("this.start(spec, RANK_MATCH_PLAYERS, m.ghosts, 'rank');");
    expect(app).toContain("if (this.vsKind === 'rank' && reason === 'manual') return;");
    expect(app).toContain("this.spectBar.setSkip(this.vsKind !== 'rank');");
    expect(app).toContain("this.elPauseBtn.hidden = this.vsKind === 'rank';");
    expect(app).toContain("if (!vs || this.spect === null || vs.online || this.vsKind === 'rank') return;");
    expect(app).toContain("again: { label: 'もう一度（また待ち行列へ）', enabled: true },");
    expect(app).toMatch(/if \(this\.vsKind === 'rank'\) this\.openRankMatch\(\);\s*else if \(this\.vs\?\.online\) this\.onlineAgain\(\);/);
    const rm = app.slice(app.indexOf('private openRankMatch'), app.indexOf('// ---- 進行 ----'));
    for (const w of ['saveRecords', 'localRank', 'this.reg', 'addAnswer', 'makeRecord', 'takeRun']) expect(rm).not.toContain(w);
    // 記録（ゴースト）はプレイ中ではなく待っているあいだに取る
    expect(app.match(/fetchGhosts\(/g)).toHaveLength(2);
  });
});

describe('表記（ユーザー決定 2026-12-01「オンライン対戦とはせず対戦とだけ」：相手は人・CPU・ゴーストのどれでもありうる）', () => {
  it('画面の文字（文字列）に「オンライン」「サーバー」を出さない。つながらないときだけ「通信」と書く', () => {
    const files = ['../src/app/app.ts', '../src/app/rankMatch.ts', '../src/app/versusPlay.ts', '../src/app/ghostPlay.ts', '../src/ui/title.ts', '../src/ui/online.ts', '../src/ui/rankMatch.ts', '../src/ui/versus.ts', '../src/ui/dev.ts', '../src/ui/hud.ts', '../src/ui/result.ts'];
    for (const f of files) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/\s\/\/ .*$/gm, '');
      const strings = src.match(/'[^'\n]*'|`[^`]*`/g) ?? [];
      const bad = strings.filter((s) => /オンライン|サーバー/.test(s));
      expect(bad, f).toEqual([]);
    }
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(app).toContain("const text = code === 'network' ? NET_ERROR_TEXT : (ERROR_TEXT[code] ?? msg);");
  });
});

describe('観戦の遅れ・待ち時間の延長（docs/online-design.md 14.6。ユーザー「10秒遅れぐらいで観戦」「待ち時間短い」）', () => {
  const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../src/ui/versus.ts', import.meta.url), 'utf8');
  const wait = readFileSync(new URL('../src/ui/rankMatch.ts', import.meta.url), 'utf8');
  const dev = readFileSync(new URL('../src/ui/dev.ts', import.meta.url), 'utf8');

  it('① 観戦中は「◯秒前の様子」を観戦のバー（画面の下）に小さく出す。真ん中には出さない', () => {
    expect(ui).toContain("this.lag = h('small', { class: 'sp-lag', id: 'spectate-lag', hidden: true });");
    expect(ui).toContain('`${lagSec}秒前の様子`');
    expect(app).toContain('if (v.lagging === true && v.displayLagMs) return Math.max(1, Math.round(v.displayLagMs(t) / 1000));');
    expect(app.match(/this\.spectBar\.show\([^;]*\);/g)!.every((c) => c.includes('this.lagSec('))).toBe(true);
    expect(app).not.toMatch(/setCountdown\([^)]*秒前/);
  });

  it('② 脱落の知らせ・のこり人数・観戦の切り替えは view(t)（遅らせた画面）から。drainOthers の out では出さない', () => {
    const hv = app.slice(app.indexOf('private handleVersus'), app.indexOf('private watchOuts'));
    expect(hv).not.toContain('toast');
    const wo = app.slice(app.indexOf('private watchOuts'), app.indexOf('private endVersus'));
    expect(wo).toContain('const view = vs.v.view(vs.clock.timeF);');
    expect(wo).toContain("const alive = view.filter((p) => p.state === 'run' || p.state === 'stop').length;");
    expect(wo).toContain('if (this.spect === p.id) this.spect = spectateTarget(view, null, 0);');
  });

  it('③ 遅らせた観戦の途中で終わったら、遅れが追いつくまで待つ（「結果へ」で先に進める）', () => {
    expect(app).toMatch(/if \(this\.spect !== null && vs\.v\.lagging === true\) \{[^}]*this\.endPending = true;\s*this\.spectBar\.setSkip\(true, '結果へ'\);/);
    expect(app).toMatch(/if \(this\.endPending && vs\.v\.lagging !== true\) \{/);
    expect(app).toMatch(/private skipSpectate\(\): void \{\s*const vs = this\.vs;\s*if \(this\.endPending\) \{/);
  });

  it('④ 開発者画面：通信の対戦の値（DevPrefs）。ON のときだけ、開発時・?dev=1 で OnlineClient に渡す。保存は parseDevPrefs で点検', () => {
    for (const k of ['laneShowOut', 'laneShowRunning', 'spectateDelayMs', 'laneStyle', 'laneCapRunners', 'rankedWaitMs', 'rankedExtendMs', 'rankedExtendBelowMs', 'rankedMaxWaitMs', 'rankedBotDisplay']) expect(dev).toContain(k);
    // 延長ルール（2026-12-02 ユーザー「残り30秒未満で人が来たら10秒足す」）の言い方
    expect(dev).toContain("sec('rankedExtendBelowMs', 'この秒数未満のときに人が来たら延ばす', 0, 300)");
    expect(dev).toContain("sec('rankedExtendMs', '残りが少ないときに人が来たら足す秒数', 0, 120)");
    expect(dev).not.toContain('残りをこの秒数まで戻す');
    expect(dev).toContain("id: 'f-odev-on'");
    expect(app).toContain('const c: OnlineClient = new OnlineClient({ base: this.onlineBase, dev: this.onlineClientDev(), human });');
    expect(app).toMatch(/return dev && od\.on && Object\.keys\(od\.prefs\)\.length > 0 \? od\.prefs : null;/);
    expect(defaultSettings().onlineDev).toEqual({ on: false, prefs: {} });
    const n = normalizeSettings({ onlineDev: { on: true, prefs: { laneShowOut: 'live', spectateDelayMs: 5000, rankedWaitMs: 1, bogus: 1 } } }).onlineDev;
    expect(n).toEqual({ on: true, prefs: { laneShowOut: 'live', spectateDelayMs: 5000 } });
    // 開発者の値は条件・自己ベストのキーに入らない
    const s = defaultSettings();
    s.onlineDev = n;
    expect(makeSpec(s, 3).bestKey).toBe(makeSpec(defaultSettings(), 3).bestKey);
  });

  it('⑤ 待ち画面：「人が来ると少し延びます」。秒数は文に書かない。バーは延びても戻さない', () => {
    expect(wait).toContain("人が来ると少し延びます。");
    expect(wait).not.toMatch(/[0-9０-９]+秒[^前]/);
    expect(wait).toContain('barW = Math.max(barW,');
  });
});
