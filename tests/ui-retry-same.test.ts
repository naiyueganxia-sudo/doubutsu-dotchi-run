import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeSpec, respec } from '../src/app/run.ts';
import { defaultSettings } from '../src/app/settings.ts';
import { canRetrySame } from '../src/ui/result.ts';

/**
 * 結果画面の「同じコースで再挑戦」は開発者だけ（ユーザー決定 Q-29「開発者だけにする」2026-12-08）。
 * 問題と正解の位置を覚えられるので、一般の結果画面には出さない。「もう一度（新しいコース）」は残す
 */
describe('同じコースで再挑戦は開発者設定のプレイだけ', () => {
  it('通常プレイ（category normal）は出さない。開発者設定のプレイ（category dev）は出す。開発者の再挑戦の続きも出す', () => {
    const s = defaultSettings();
    expect(canRetrySame(makeSpec(s))).toBe(false);
    const dev = makeSpec({ ...s, dev: { ...s.dev, enabled: true } });
    expect(dev.category).toBe('dev');
    expect(canRetrySame(dev)).toBe(true);
    expect(canRetrySame(respec(dev))).toBe(true);
  });

  it('結果画面：ボタンと「R：同じコース」の案内は canRetrySame のときだけ。新しいコースのボタンはいつも出す', () => {
    const ui = readFileSync(new URL('../src/ui/result.ts', import.meta.url), 'utf8');
    expect(ui).toContain("const same = canRetrySame(p.spec);");
    expect(ui).toContain("same ? h('button', { type: 'button', class: 'btn', id: 'btn-retry-same', onclick: () => p.onRetrySame() }, '同じコースで再挑戦') : null,");
    expect(ui).toContain("same ? 'Enter：もう一度 ／ R：同じコース ／ Esc：タイトル' : 'Enter：もう一度 ／ Esc：タイトル'");
    expect(ui).toContain("h('button', { type: 'button', class: 'btn primary', id: 'btn-retry-new', onclick: () => p.onRetryNew() }, 'もう一度（新しいコース）'),");
    expect(ui).toContain("return spec.category === 'dev';");
  });

  it('キー操作：R の同じコースも開発者設定のプレイだけ', () => {
    const app = readFileSync(new URL('../src/app/app.ts', import.meta.url), 'utf8');
    expect(app).toContain("} else if (code === 'KeyR' && this.spec && !this.vs && canRetrySame(this.spec)) this.start(respec(this.spec));");
    // respec（同じシード）を呼ぶのは、結果画面のボタンと R キーの2か所だけ
    expect(app.match(/respec\(/g)).toHaveLength(2);
  });
});
