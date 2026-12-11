import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { devQuery, showDevEntry } from '../src/app/devEntry.ts';
import { defaultSettings } from '../src/app/settings.ts';
import { ACCURACY_MIN_SAMPLES, accuracyFor, accuracyText, addAnswer, emptyStats } from '../src/app/stats.ts';
import { pairKey } from '../src/course/index.ts';

/** R-49（ユーザー決定 2026-12-11「全部推奨」）：Q-13 正解率の表示・Q-30 開発者画面の入口 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('Q-13 正解率の表示', () => {
  it('既定は3か所とも OFF', () => {
    expect(defaultSettings().accuracy).toEqual({ question: false, after: false, result: false });
  });

  it('組み合わせごと（左右・どちらが正解かによらない）。5回未満は「集計中」、5回から％', () => {
    expect(ACCURACY_MIN_SAMPLES).toBe(5);
    const k = pairKey('yomi', 'neko', 'inu');
    expect(pairKey('yomi', 'inu', 'neko')).toBe(k);
    const st = emptyStats();
    for (let i = 0; i < 4; i++) addAnswer(st, k, i % 2 === 0);
    expect(accuracyText(accuracyFor(st, k))).toBe('集計中');
    addAnswer(st, k, true);
    expect(accuracyText(accuracyFor(st, k))).toBe('正解率 60%');
    expect(accuracyText(accuracyFor(st, pairKey('yomi', 'neko', 'tori')))).toBe('集計中');
  });

  it('数えるのは自分の通常プレイだけ（開発者設定・対戦は数えない）。表示が OFF の場所は出さない', () => {
    const app = read('src/app/app.ts');
    expect(app).toContain("if (this.spec?.category === 'normal' && !this.vs) {\n            addAnswer(this.stats, pk, ev.correct);");
    expect(app).toContain('if (!this.settings.accuracy[place]) return null;');
  });

  it('全体の集計は作らない：正解率の記録はどこにも送らない', () => {
    const src = read('src/app/stats.ts');
    expect(src).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
    for (const p of ['src/online/client.ts', 'src/net/rankingClient.ts']) {
      let t = '';
      try {
        t = read(p);
      } catch {
        continue;
      }
      expect(t).not.toContain('kanji-run/stats');
      expect(t).not.toMatch(/from '\.\.\/app\/stats\.ts'/);
    }
  });
});

describe('Q-30 開発者画面の入口', () => {
  it('開発中はいつも出す。公開用のビルドでは ?dev=1 で開いたときだけ', () => {
    expect(showDevEntry({ prod: false, search: '' })).toBe(true);
    expect(showDevEntry({ prod: true, search: '' })).toBe(false);
    expect(showDevEntry({ prod: true, search: '?online=x' })).toBe(false);
    expect(showDevEntry({ prod: true, search: '?dev=1' })).toBe(true);
    expect(showDevEntry({ prod: true, search: '?online=x&dev=1' })).toBe(true);
    expect(showDevEntry({ prod: true, search: '?dev=0' })).toBe(false);
    expect(devQuery('?dev=1')).toBe(true);
  });

  it('タイトルは showDev だけで決める（開発者設定 ON だけでは出さない）。?dev=1 で開発者画面がすぐ開くのは前のまま', () => {
    const title = read('src/ui/title.ts');
    const app = read('src/app/app.ts');
    expect(title).toContain("p.showDev ? h('button', { type: 'button', class: 'btn ghost small', id: 'btn-dev'");
    expect(title).not.toContain('p.showDev || dev');
    expect(app).toContain('showDev: showDevEntry({ prod: import.meta.env.PROD, search: location.search }),');
    expect(app).toContain("if (new URLSearchParams(location.search).get('dev') === '1') this.openDev();");
  });
});
