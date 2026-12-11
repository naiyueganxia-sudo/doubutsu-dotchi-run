import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeSpec, prepareRun, type RunSpec } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { ME, VersusSession, buildVersus, clampPlayers, playerName, spectateTarget } from '../src/app/versusPlay.ts';
import { courseFactory } from '../src/app/run.ts';
import { replayVersus, type PlayerView } from '../src/core/versus.ts';
import { ANIMAL_IDS } from '../src/render/animals.ts';

/**
 * CPU 対戦の画面側（ユーザー決定 2026-12-01：人数は自分で 2〜8 人・CPU の強さは混ざる・停止は各自・脱落後は観戦できる）。
 * 対戦の進行はコア（src/core/versus.ts）。ここでは画面側のつなぎ（VersusSession）・設定・記録に入れないことを確かめる
 */

function setup(n: number, seed = 777, animal: string | null = null) {
  const spec: RunSpec = makeSpec(defaultSettings());
  spec.seed = seed;
  const prep = prepareRun(spec);
  if (!prep.ok) throw new Error('prepare');
  const v = buildVersus(spec, prep.course, n, animal as never);
  return { spec, prep, v, s: new VersusSession(v, 1_000_000) };
}

describe('設定', () => {
  it('対戦の人数は 2〜8 に収める（初期 4・仮値）。人数は条件・自己ベストのキーに入らない。あそびかたの設定は持たない（タイトルはいつもひとりで）', () => {
    const d = defaultSettings();
    expect(d).not.toHaveProperty('playMode');
    expect(d.versusPlayers).toBe(4);
    expect(normalizeSettings({ versusPlayers: 8 }).versusPlayers).toBe(8);
    // 以前の保存データの playMode: 'versus' は読み捨てる
    expect(normalizeSettings({ playMode: 'versus', versusPlayers: 99 })).not.toHaveProperty('playMode');
    expect(normalizeSettings({ versusPlayers: 99 }).versusPlayers).toBe(8);
    expect(normalizeSettings({ versusPlayers: 1 }).versusPlayers).toBe(2);
    expect(clampPlayers('a')).toBe(4);
    const s = defaultSettings();
    s.versusPlayers = 6;
    const a = makeSpec(defaultSettings(), 5);
    const b = makeSpec(s, 5);
    expect(b.cfg).toEqual(a.cfg);
    expect(b.bestKey).toBe(a.bestKey);
  });
});

describe('入口（ユーザー決定 2026-12-01：CPU 対戦は通常の画面から外す・開発者画面からだけ起動）', () => {
  const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
  const title = readFileSync(new URL('../src/ui/title.ts', import.meta.url), 'utf8');
  const dev = readFileSync(new URL('../src/ui/dev.ts', import.meta.url), 'utf8');
  it('タイトルに「CPU と対戦」・人数・あそびかたを出さず、スタートはいつもひとりで', () => {
    for (const w of ['CPU と対戦', 'mode-versus', 'mode-solo', 'あそびかた', 'versusPlayers', '対戦スタート']) expect(title).not.toContain(w);
    const i0 = app.indexOf('private startMode');
    const sm = app.slice(i0).split(/\r?\n {2}\}\r?\n/)[0]!;
    expect(sm).toContain('this.start(makeSpec(this.settings));');
    expect(sm).not.toContain('versus');
  });
  it('開発者画面に CPU 対戦の人数と開始ボタンがあり、app.ts は人数を渡して対戦を始める', () => {
    expect(dev).toContain("id: 'btn-dev-versus', onclick: () => p.onVersus!(s.versusPlayers)");
    expect(dev).toMatch(/'data-players': n/);
    expect(app).toContain('onVersus: (players) => void this.startCpuVersus(players)');
    const sc = app.slice(app.indexOf('private async startCpuVersus'), app.indexOf('private start(spec'));
    expect(sc).toContain("this.start(spec, players, ghosts, 'dev');");
  });
});

describe('対戦の組み立て', () => {
  it('人数ぶんの席（0番が自分）・動物は重複なし・自分の希望が通る', () => {
    for (const n of [2, 5, 8]) {
      const { v } = setup(n, 11, 'fox');
      expect(v.players).toHaveLength(n);
      expect(v.players[ME]).toMatchObject({ kind: 'human', animal: 'fox' });
      expect(v.players.slice(1).every((p) => p.kind === 'cpu' && p.level !== null)).toBe(true);
      const animals = v.players.map((p) => p.animal);
      expect(new Set(animals).size).toBe(n);
      for (const a of animals) expect(ANIMAL_IDS).toContain(a);
      expect(playerName(v.players[ME]!)).toBe('あなた');
    }
  });
});

describe('VersusSession（自分の画面の進行）', () => {
  it('自分が何もしないと脱落しても対戦は続き（観戦）、最後は end で終わる。自分のイベントと他人のイベントを分ける', () => {
    const { s } = setup(4, 2024);
    s.begin(0);
    let real = 0;
    let ownOver = false;
    let runningAfterOut = false;
    let end = false;
    const kinds = new Set<string>();
    while (!end && real < 3_600_000) {
      real += 500;
      for (const ev of s.frame(real)) {
        kinds.add(`own:${ev.type}`);
        if (ev.type === 'over') {
          ownOver = true;
          runningAfterOut = s.running || s.v.isOver();
        }
      }
      for (const e of s.drainOthers()) {
        kinds.add(e.type);
        if (e.type === 'other') expect(e.ev).not.toHaveProperty('lane');
        if (e.type === 'end') end = true;
      }
    }
    expect(ownOver).toBe(true);
    expect(runningAfterOut).toBe(true);
    expect(end).toBe(true);
    expect(kinds.has('own:gate')).toBe(true);
    expect(kinds.has('other')).toBe(true);
    expect(kinds.has('out')).toBe(true);
    expect(s.v.standings()).toHaveLength(4);
    // 脱落後の入力は受け付けない
    expect(s.press(0, real)).toBe(false);
  });

  it('画面で遊んだ対戦は、同じシードと自分の操作記録からコアの再生（replayVersus）で同じ順位・スコアになる', () => {
    const run = (stepMs: number) => {
      const { s } = setup(5, 31337);
      s.begin(0);
      let real = 0;
      let k = 0;
      while (!s.v.isOver() && real < 3_600_000) {
        // 自分は 700ms ごとに左右を入れる
        if (real % 700 < stepMs) s.press((k++ % 2) as 0 | 1, real);
        real += stepMs;
        s.frame(real);
        s.drainOthers();
      }
      return s;
    };
    const a = run(50);
    const b = run(130);
    const std = (x: { standings(): { id: number; rank: number; gates: number; score: number }[] }) => x.standings().map((r) => `${r.id}:${r.rank}:${r.gates}:${r.score}`);
    const { spec, prep } = setup(5, 31337);
    const rep = replayVersus(
      { seed: spec.seed, cfg: spec.cfg, makeCourse: courseFactory(spec.courseCfg), players: a.v.players.map((p) => ({ kind: p.kind, level: p.level ?? undefined, animal: p.animal })), animalPool: ANIMAL_IDS },
      a.v.humanInputs(),
      7_200_000,
    );
    void prep;
    expect(std(rep)).toEqual(std(a.v));
    // フレームの刻みが違うと入力の時刻が変わりうるので、こちらは終わることだけ確かめる
    expect(b.v.isOver()).toBe(true);
  });

  it('一時停止中は進まず、入力も捨てる', () => {
    const { s } = setup(3, 5);
    s.begin(0);
    s.frame(1000);
    const t = s.v.now;
    s.pause(1000, 'manual');
    expect(s.press(0, 1500)).toBe(false);
    s.frame(5000);
    expect(s.v.now).toBe(t);
    s.resume(5000);
    s.frame(5600);
    expect(s.v.now).toBe(t + 600);
    expect(s.pauses).toHaveLength(1);
  });

  it('観戦をとばすと最後まで計算して終わる（自分が走っている間はとばせない）', () => {
    const { s } = setup(6, 99);
    s.begin(0);
    expect(s.skipToEnd()).toBe(false);
    let real = 0;
    while (!s.game.isOver()) {
      real += 1000;
      s.frame(real);
    }
    if (!s.v.isOver()) {
      expect(s.skipToEnd()).toBe(true);
      expect(s.v.isOver()).toBe(true);
    }
    expect(s.v.standings().map((r) => r.id).sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('観戦で見る相手', () => {
  const pv = (id: number, state: PlayerView['state'], D: number) => ({ id, state, D }) as PlayerView;
  it('最初はいちばん先を走っている人。左右で走っている人だけを順に回る。脱落した人は飛ばす', () => {
    const view = [pv(0, 'out', 5), pv(1, 'run', 9), pv(2, 'out', 7), pv(3, 'stop', 12), pv(4, 'run', 3)];
    expect(spectateTarget(view, null, 0)).toBe(3);
    expect(spectateTarget(view, 3, 1)).toBe(4);
    expect(spectateTarget(view, 4, 1)).toBe(1);
    expect(spectateTarget(view, 1, -1)).toBe(4);
    // 見ていた人が脱落したら、いちばん先の人へ
    expect(spectateTarget(view, 2, 0)).toBe(3);
  });
});

describe('記録に入れない・相手のレーンを見せない（app.ts・ui/versus.ts）', () => {
  const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../src/ui/versus.ts', import.meta.url), 'utf8');
  it('対戦は整理券を使わず、結果画面で自己ベスト・端末のランキング・登録欄・正解率に触らない', () => {
    expect(app).toMatch(/if \(versusPlayers === undefined && spec\.category === 'normal' && !spec\.sameSeed\)/);
    const fv = app.slice(app.indexOf('private finishVersus'), app.indexOf('private handleVersus')) + app.slice(app.indexOf('private async startCpuVersus'), app.indexOf('private start(spec')) + app.slice(app.indexOf('private startOnline'), app.indexOf('// ---- 進行 ----'));
    for (const w of ['saveRecords', 'records.best', 'localRank', 'this.reg', 'addAnswer', 'makeRecord']) expect(fv).not.toContain(w);
    expect(app.slice(app.indexOf('private finish('), app.indexOf('private finishVersus'))).toMatch(/if \(this\.vs && s && spec\) return this\.finishVersus\(reason\);\s*if \(!s \|\| !spec \|\| !course\) return this\.showTitle\(\);\s*s\.stop\(\);/);
    expect(app).toMatch(/this\.spec\?\.category === 'normal' && !this\.vs\) \{\s*addAnswer/);
  });

  it('相手の帯・観戦のバーは公開情報（view）だけを使い、レーンを出さない。観戦の横位置はコアの laneX（観戦中だけ数値）', () => {
    expect(ui).not.toMatch(/\blane\b|laneX|answerLane/);
    expect(app).toContain('})(vs.v.laneX(vs.me, watch.id, vt)),');
    // laneX が null のときは真ん中へ戻さず、最後に分かっている横位置（一度も分からなければ最初のレーン）
    expect(app).not.toMatch(/laneX\([^)]*\) \?\? 0\.5/);
    expect(app).toContain('return lx ?? this.spectX.get(watch.id) ?? g.cfg.initialLane;');
    // 自分の席は固定の 0 ではなく vs.me（オンラインは席が 0 とは限らない）
    expect(app).not.toMatch(/\bME\b/);
    // 自分の席は固定の 0 ではなく vs.me（オンラインは席が 0 とは限らない）
    expect(app).not.toMatch(/ME/);
  });
});
