import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeSpec } from '../src/app/run.ts';
import { WAIT_ANIMAL_REVEALS, defaultSettings, defaultWaitAnimals, normalizeSettings } from '../src/app/settings.ts';
import { HIDDEN_ANIMALS_NOTE, seatFeedText } from '../src/ui/rankMatch.ts';

/**
 * 待ち画面で、始まるまでほかの参加者の動物を隠す（ユーザーの感想 2026-12-09「人も、CPUも始まるまでは動物がわからない方がいいかも」）。
 * 仮の決め方：自分の動物は見せる／ランクマッチ（端末だけのときも）は隠す／プライベートルームは今のまま見せる。開発者画面で切り替える。
 * 画面で隠すだけ（通信で届いた動物は使わないだけ。不正対策ではない）
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('設定 waitAnimals（仮）', () => {
  it('既定：ランクマッチは隠す・プライベートルームは見せる。おかしな値は既定に戻す', () => {
    expect(defaultWaitAnimals()).toEqual({ ranked: 'hide', room: 'show' });
    expect(defaultSettings().waitAnimals).toEqual({ ranked: 'hide', room: 'show' });
    expect(normalizeSettings({}).waitAnimals).toEqual({ ranked: 'hide', room: 'show' });
    expect(normalizeSettings({ waitAnimals: { ranked: 'show', room: 'hide' } }).waitAnimals).toEqual({ ranked: 'show', room: 'hide' });
    expect(normalizeSettings({ waitAnimals: { ranked: 'x', room: 3 } }).waitAnimals).toEqual({ ranked: 'hide', room: 'show' });
    expect(normalizeSettings({ waitAnimals: 'hide' }).waitAnimals).toEqual({ ranked: 'hide', room: 'show' });
    expect(WAIT_ANIMAL_REVEALS.map((x) => x.id)).toEqual(['hide', 'show']);
  });

  it('見せ方を変えても、条件・自己ベストのキー・ゲームの設定は変わらない', () => {
    const s = defaultSettings();
    s.waitAnimals = { ranked: 'show', room: 'hide' };
    expect(makeSpec(s, 3).bestKey).toBe(makeSpec(defaultSettings(), 3).bestKey);
    expect(makeSpec(s, 3).cfg).toEqual(makeSpec(defaultSettings(), 3).cfg);
  });
});

describe('ランクマッチの待ち画面', () => {
  const ui = read('src/ui/rankMatch.ts');
  const app = read('src/app/app.ts');

  it('隠すときは、自分の席だけ本当の動物・ほかの席は「？」の影（mysteryCard）', () => {
    expect(ui).toContain('const hidden = p.hideOthers === true && !isMe;');
    expect(ui).toContain("hidden ? mysteryCard(34, 32, 'rv-face') : animalCard(st.animals[i] ?? null, 34, 32, 'rv-face')");
  });

  it('隠すときは、入ってきたお知らせにも動物の名前を出さない', () => {
    expect(ui).toContain('(p.hideOthers ? null : (st.animals[i] ?? null))');
    expect(seatFeedText([null], 0)).toBe('だれかが 入ってきた！');
    expect(seatFeedText([null], 1)).toBe('入れかわり！ だれかが 入ってきた！');
    expect(seatFeedText([null, null], 0)).toBe('2人 入ってきた！');
  });

  it('隠すときは案内に一言そえる。自分の動物の案内はそのまま', () => {
    expect(HIDDEN_ANIMALS_NOTE).toContain('始まるまで');
    expect(ui).toContain("${p.hideOthers ? HIDDEN_ANIMALS_NOTE : ''}あなたの どうぶつ：");
  });

  it('app：通信の待ち行列も端末だけの待ち行列も、同じ設定（waitAnimals.ranked）で隠す', () => {
    expect(app).toContain("hideOthers: this.settings.waitAnimals.ranked === 'hide',");
    // 待ち画面はひとつ（renderMatchWait）で、通信・端末だけの両方がここを通る
    expect(app.match(/renderMatchWait\(/g)?.length).toBe(1);
  });
});

describe('プライベートルームの待合室', () => {
  const ui = read('src/ui/online.ts');
  const app = read('src/app/app.ts');

  it('設定で隠すときだけ、スタート前のほかの人（友だち・ゴースト・CPU）を「？」の影と「ひみつ」にする。観戦席は今までどおり', () => {
    expect(app).toContain("hideAnimals: this.settings.waitAnimals.room === 'hide',");
    expect(ui).toContain("const hidden = p.hideAnimals === true && r.state === 'lobby' && m.id !== p.me && !watching;");
    expect(ui).toContain("hidden ? mysteryCard(34, 32, 'rv-face')");
    expect(ui).toContain("watching ? '観戦' : hidden ? 'ひみつ'");
  });
});

describe('「？」の影の絵と開発者画面', () => {
  it('影はだれでも同じ形（動物の id を受け取らない）', () => {
    const a = read('src/ui/animal.ts');
    expect(a).toMatch(/export function mysteryCard\(w: number, hgt: number, cls = 'animal-card'\): HTMLCanvasElement/);
  });

  it('開発者画面：ランクマッチ・ルームそれぞれ切り替えられる（「この値を使う」に関係なく出す）', () => {
    const dev = read('src/ui/dev.ts');
    expect(dev).toContain("row('ranked', 'ランクマッチ（端末だけのときも）')");
    expect(dev).toContain("row('room', 'プライベートルームの待合室')");
    expect(dev).toContain('    waitAnimalsRows(s, refresh, rerender),\n    od.on');
  });
});
