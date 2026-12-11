import { h } from './dom.ts';

/**
 * Turnstile（Cloudflare の「人か機械か」の確認。docs/online-design.md 16.8④）の答えを用意する。
 * ランクマッチの受付につなぐたびに OnlineClient の human() から呼ばれる（答えは1回しか使えないので、毎回ウィジェットを描き直す）。
 * ウィジェットはランクマッチの待ち画面の #match-human に出す（なければ画面の下に浮かせて出す）。
 * 公式のスクリプト（challenges.cloudflare.com）を明示描画で読み込む。読み込めない・答えが出ないときは null（サーバーが human のエラーで断る）。
 * サイトキーは OnlineClient の cfg.turnstileSiteKey（手元は Cloudflare 公開のテスト用キー＝いつも通る）。見本は src/online/demo.ts
 */

type Ts = { render(el: HTMLElement, o: Record<string, unknown>): string; remove(id: string): void };

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** ウィジェットを出してから答えが出るまで待つ長さ（これを過ぎたら null） */
export const TURNSTILE_WAIT_MS = 60_000;
/** ウィジェットの上の案内（仮） */
export const TURNSTILE_NOTE = 'ならぶ前の確認です。チェックが出たら押してね';

let loading: Promise<Ts | null> | null = null;

function loadTurnstile(): Promise<Ts | null> {
  const w = window as unknown as { turnstile?: Ts };
  if (w.turnstile) return Promise.resolve(w.turnstile);
  if (loading) return loading;
  loading = new Promise<Ts | null>((resolve) => {
    const sc = document.createElement('script');
    sc.src = SCRIPT_URL;
    sc.async = true;
    const timer = setTimeout(() => resolve(null), 15_000);
    sc.onload = () => {
      clearTimeout(timer);
      resolve(w.turnstile ?? null);
    };
    sc.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    document.head.appendChild(sc);
  }).then((ts) => {
    if (!ts) loading = null; // 読み込めなかったら次にまた試す
    return ts;
  });
  return loading;
}

/**
 * 答えを1つ用意する。box() はウィジェットを置く場所（呼ばれた時点ではまだ画面がないことがあるので、読み込みのあとで探す）。
 * 置き場所がなければ body の下に浮かせて出し、終わったら消す
 */
export async function turnstileToken(siteKey: string, box: () => HTMLElement | null): Promise<string | null> {
  await new Promise((r) => setTimeout(r, 0));
  const ts = await loadTurnstile();
  if (!ts) return null;
  let host = box();
  let floating = false;
  if (!host) {
    host = h('div', { class: 'ts-float', id: 'ts-float' });
    document.body.appendChild(host);
    floating = true;
  }
  const slot = h('div', { class: 'ts-slot' });
  host.replaceChildren(h('p', { class: 'note ts-note' }, TURNSTILE_NOTE), slot);
  host.hidden = false;
  return new Promise<string | null>((resolve) => {
    let id: string | null = null;
    let done = false;
    const finish = (tok: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        if (id !== null) ts.remove(id);
      } catch {
        /* もう消えている */
      }
      if (floating) host!.remove();
      else {
        host!.replaceChildren();
        host!.hidden = true;
      }
      resolve(tok);
    };
    const timer = setTimeout(() => finish(null), TURNSTILE_WAIT_MS);
    try {
      id = ts.render(slot, {
        sitekey: siteKey,
        callback: (tok: string) => finish(tok),
        'error-callback': () => finish(null),
        'expired-callback': () => finish(null),
      });
    } catch {
      finish(null);
    }
  });
}
