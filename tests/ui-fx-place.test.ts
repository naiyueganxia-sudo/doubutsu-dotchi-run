import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Effects } from '../src/render/effects.ts';

/**
 * プレイ中の演出の文字を、問題・選択肢を読む場所（画面の中ほど〜ゲートのまわり）に出さない（2026-11-30 ユーザー「気が散る」）。
 * レベルアップ・コンボ・得点の加算は HUD のそば（src/ui/hud.ts）、爽快感は画面の左右の縁の光（Effects.edgeGlow）で
 */

function recCtx() {
  const calls: { name: string; args: unknown[] }[] = [];
  const target: Record<string, unknown> = {
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ name: 'createLinearGradient', args });
      return { addColorStop: () => undefined };
    },
    fillRect: (...args: unknown[]) => calls.push({ name: 'fillRect', args }),
  };
  const ctx = new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k as string];
      return () => undefined;
    },
    set(t, k, v) {
      t[k as string] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe('画面の左右の縁の光', () => {
  it('左右の縁（幅は画面の 7%・最低 18px）だけに色をのせ、中央には塗らない。時間がたつと消える', () => {
    const fx = new Effects();
    fx.edgeGlow('255,228,92', 400);
    const { ctx, calls } = recCtx();
    fx.draw(ctx, 375, 812, 'sans-serif');
    const rects = calls.filter((c) => c.name === 'fillRect').map((c) => c.args as number[]);
    expect(rects).toHaveLength(2);
    for (const [x, , w] of rects) {
      expect(w).toBeLessThanOrEqual(Math.max(18, 375 * 0.07) + 1e-6);
      // 中央（画面幅の 20%〜80%）には入らない
      expect(x + w <= 375 * 0.2 || x >= 375 * 0.8).toBe(true);
    }
    fx.update(500);
    const r2 = recCtx();
    fx.draw(r2.ctx, 375, 812, 'sans-serif');
    expect(r2.calls.filter((c) => c.name === 'fillRect')).toHaveLength(0);
  });

  it('演出軽減 ON では出さない', () => {
    const fx = new Effects();
    fx.reduced = true;
    fx.edgeGlow('255,228,92', 400);
    const { ctx, calls } = recCtx();
    fx.draw(ctx, 375, 812, 'sans-serif');
    expect(calls.filter((c) => c.name === 'fillRect')).toHaveLength(0);
  });
});

describe('プレイ中の演出の文字の置き場所（app.ts）', () => {
  const src = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');

  it('レベルアップは画面の中ほどの大きな帯ではなく HUD のお知らせ。大きな帯は自分の走りが終わったときだけ（ゲームオーバー・対戦の勝ち／終了・対戦での脱落）', () => {
    const banners = src.match(/fx\.banner\(/g) ?? [];
    // おしまい・対戦の勝ち・対戦終了・観戦席の対戦終了（プライベートルームの観戦席。対戦が終わったとき）・対戦での脱落
    expect(banners).toHaveLength(5);
    expect(src).toMatch(/fx\.banner\('おしまい！'/);
    // 対戦の帯は、終了（endVersus）と自分の脱落（ownOut）の中だけ
    const ev = src.slice(src.indexOf('private endVersus'), src.indexOf('private switchSpectate'));
    expect(ev.match(/fx\.banner\(/g)).toHaveLength(4);
    const lv = src.slice(src.indexOf("case 'levelUp'"), src.indexOf("case 'stopStart'"));
    expect(lv).not.toContain('fx.banner(');
    expect(src).toMatch(/hud\.toast\('SPEED UP!'/);
  });

  it('コンボと得点の加算は HUD に出す（画面の中ほどに COMBO の文字を出さない）', () => {
    expect(src).not.toMatch(/fx\.text\(`\$\{ev\.combo\} COMBO/);
    expect(src).not.toMatch(/fx\.text\(`\+\$\{ev\.points\}`/);
    expect(src).toMatch(/hud\.addPoints\(ev\.points\)/);
    expect(src).toMatch(/hud\.combo\(ev\.combo\)/);
  });
});
