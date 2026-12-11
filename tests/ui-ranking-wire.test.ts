import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeSpec, respec } from '../src/app/run.ts';
import { defaultSettings } from '../src/app/settings.ts';
import { rankingEligibility } from '../src/net/rankingTarget.ts';

/**
 * 画面へのランキングの組み込み（ランキング担当 ranking-report.md 3章の手順）。
 * app.ts は DOM に依存するので、要の部分はソースの形で確かめる
 */

const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
const result = readFileSync(new URL('../src/ui/result.ts', import.meta.url), 'utf8');
const title = readFileSync(new URL('../src/ui/title.ts', import.meta.url), 'utf8');

describe('整理券とシード', () => {
  it('通常プレイの新しいコースだけ整理券を使い、シードを prepareRun の前に差し替える', () => {
    const i = app.indexOf('private start(spec: RunSpec');
    const body = app.slice(i, app.indexOf('const prep = prepareRun(spec);', i) + 40);
    expect(body).toMatch(/if \(versusPlayers === undefined && spec\.category === 'normal' && !spec\.sameSeed\) \{\s*const run = this\.rank\.takeRun\(\);\s*if \(run\) spec\.seed = run\.seed;\s*this\.run = run;/);
    expect(body.indexOf('takeRun')).toBeLessThan(body.indexOf('prepareRun(spec)'));
    expect(app.match(/takeRun\(/g)).toHaveLength(1);
  });

  it('整理券のシードで始めた通常プレイは登録の対象、開発者設定・同じコースの再挑戦は対象外', () => {
    const spec = makeSpec(defaultSettings());
    spec.seed = 123456; // 整理券のシードに差し替えたもの
    expect(rankingEligibility(spec, 'barrier', 50, 123456)).toEqual({ ok: true });
    expect(rankingEligibility(respec(spec), 'barrier', 50, null)).toEqual({ ok: false, reason: 'sameSeed' });
    expect(rankingEligibility(spec, 'quit', 50, 123456)).toEqual({ ok: false, reason: 'quit' });
    const s = defaultSettings();
    s.dev.enabled = true;
    expect(rankingEligibility(makeSpec(s), 'barrier', 50, null)).toEqual({ ok: false, reason: 'dev' });
  });

  it('整理券はタイトル・一時停止・結果画面で先に取り、プレイ中は通信しない', () => {
    expect(app.match(/this\.rank\.prefetchRun\(\)/g)?.length).toBe(3);
    for (const m of ['private showTitle', 'private showPause', 'private finish']) {
      const i = app.indexOf(m);
      const next = app.indexOf('\n  private ', i + 10);
      expect(app.slice(i, next)).toContain('this.rank.prefetchRun()');
    }
    const tick = app.slice(app.indexOf('private tick('), app.indexOf('private handleEvents('));
    expect(tick).not.toMatch(/this\.rank\./);
  });
});

describe('結果画面・端末の一覧・全消去', () => {
  it('finish で端末の一覧に入れ、登録欄を結果画面に置いて始める。結果画面を離れるときは leave', () => {
    const f = app.slice(app.indexOf('private finish('), app.indexOf('private onLane('));
    expect(f).toContain('this.localRank.addPlay(spec, reason, record.summary, at)');
    expect(f).toContain('ranking: this.reg.el');
    expect(f).toContain('this.reg.start({ spec, record, run: this.run, at })');
    expect(f.indexOf('saveRecords')).toBeLessThan(f.indexOf('addPlay'));
    const leave = app.slice(app.indexOf('private leaveResult'), app.indexOf('private showPause'));
    expect(leave).toContain('this.reg.leave()');
    expect(leave).toContain('this.run = null');
    for (const m of ['private showTitle', 'private start(']) expect(app.slice(app.indexOf(m), app.indexOf(m) + 400)).toContain('this.leaveResult()');
  });

  it('記録をすべて消すと、端末のランキングの一覧と前回の名前も消す', () => {
    expect(app.slice(app.indexOf('private clearAllRecords'), app.indexOf('private insets'))).toContain('this.localRank.clear()');
  });

  it('結果画面の判定方式のバッジは開発者設定のときだけ（とりまとめ暫定判断 2026-12-01）', () => {
    expect(result).toMatch(/isDev \? h\('span', \{ class: 'badge', id: 'badge-judge' \}, `判定 /);
  });

  it('タイトルの［ランキング］は押せる。ランキング画面は Esc でもどる', () => {
    expect(title).toContain("id: 'btn-ranking', onclick: () => p.onRanking()");
    expect(title).not.toContain('準備中');
    expect(app).toMatch(/case 'ranking':\s*if \(code === 'Escape'\) \{\s*this\.closeRanking\(\);/);
  });
});
