import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultOnlineConfig, parseDevPrefs } from '../src/online/config.ts';

/** Q-53 ⑥（bot らしい走りの印）の仮の値を開発者画面から変える（2026-12-11）。印は画面に出さない */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('開発者画面：bot らしい走りの印', () => {
  const dev = read('src/ui/dev.ts');

  it('「通信の対戦」の欄に6つの値（空欄・既定は通信先の既定）', () => {
    for (const k of ['botCheck', 'botCheckMinDecisions', 'botCheckFastMs', 'botCheckFastShare', 'botCheckMaxSpread', 'botCheckStreak']) {
      expect(dev).toMatch(new RegExp(`(chips|num|frac)\\('${k}',`));
    }
    const d = defaultOnlineConfig();
    expect([d.botCheck, d.botCheckMinDecisions, d.botCheckFastMs, d.botCheckFastShare, d.botCheckMaxSpread, d.botCheckStreak]).toEqual(['count', 30, 60, 0.5, 0.04, 200]);
  });

  it('画面の範囲の端の値は、通信先の点検（parseDevPrefs）を通る（ほかのオンラインの値と同じく prefs で送る）', () => {
    const lo = { botCheck: 'off', botCheckMinDecisions: 1, botCheckFastMs: 0, botCheckFastShare: 0, botCheckMaxSpread: 0, botCheckStreak: 0 };
    const hi = { botCheck: 'count', botCheckMinDecisions: 1000, botCheckFastMs: 2000, botCheckFastShare: 1, botCheckMaxSpread: 1, botCheckStreak: 10_000 };
    expect(parseDevPrefs(lo)).toEqual(lo);
    expect(parseDevPrefs(hi)).toEqual(hi);
  });

  it('印を画面に出すものは作らない（src/ui で botCheck を使うのは開発者画面の値だけ）', () => {
    const dir = new URL('../src/ui/', import.meta.url);
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.ts') || f === 'dev.ts') continue;
      expect(readFileSync(new URL(f, dir), 'utf8')).not.toMatch(/botCheck|botFlag|botMark/);
    }
  });
});
