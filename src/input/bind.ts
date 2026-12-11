import { eventTime } from '../app/clock.ts';
import type { InputMode } from '../app/settings.ts';
import type { Lane } from '../core/config.ts';
import { keyToLane, swipeLane, tapLane, type LaneCommand } from './map.ts';

/**
 * 端末入力をつなぐ。レーン入力は共通命令（LaneCommand）にして onLane へ。
 * - レーン入力を受けるのは #stage（全画面の下地）と専用ボタンだけ。HUD・画面のボタンは #stage の上に
 *   別要素として重なっているので、そこを押してもレーン入力にならない
 * - キーは押した瞬間だけ（リピートは無視）。文字入力欄にいるときは何もしない
 */
export interface InputHandlers {
  mode(): InputMode;
  swipeMinPx(): number;
  onLane(c: LaneCommand): void;
  /** レーン以外のキー（Space / Escape / Enter / KeyR など）。処理したら true */
  onKey(code: string): boolean;
}

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
}

export function bindInput(h: InputHandlers, els: { stage: HTMLElement; btnL: HTMLElement; btnR: HTMLElement }): void {
  // ---- キーボード ----
  window.addEventListener('keydown', (e) => {
    if (isTyping(e.target)) return;
    const modified = e.ctrlKey || e.metaKey || e.altKey;
    if (!modified && (e.code === 'ArrowLeft' || e.code === 'ArrowRight' || e.code === 'ArrowUp' || e.code === 'ArrowDown')) e.preventDefault();
    const lane = keyToLane(e.code, e.repeat, modified);
    if (lane !== null) {
      e.preventDefault();
      h.onLane({ lane, realT: eventTime(e), source: 'key' });
      return;
    }
    if (modified || e.repeat) return;
    const code = e.code === 'NumpadEnter' ? 'Enter' : e.code;
    if (h.onKey(code)) e.preventDefault();
  });

  // ---- 画面左右タップ／スワイプ（#stage） ----
  const swipes = new Map<number, { x: number; y: number }>();
  els.stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const mode = h.mode();
    if (mode === 'tap') {
      const r = els.stage.getBoundingClientRect();
      h.onLane({ lane: tapLane(e.clientX - r.left, r.width), realT: eventTime(e), source: 'tap' });
    } else if (mode === 'swipe') {
      swipes.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        els.stage.setPointerCapture(e.pointerId);
      } catch {
        /* 取れなくても動く */
      }
    }
  });
  els.stage.addEventListener('pointermove', (e) => {
    const s = swipes.get(e.pointerId);
    if (!s) return;
    const lane = swipeLane(e.clientX - s.x, e.clientY - s.y, h.swipeMinPx());
    if (lane === null) return;
    // 同じなぞりで反対向きにも出せるよう始点を置き直す
    swipes.set(e.pointerId, { x: e.clientX, y: e.clientY });
    h.onLane({ lane, realT: eventTime(e), source: 'swipe' });
  });
  const end = (e: PointerEvent) => swipes.delete(e.pointerId);
  els.stage.addEventListener('pointerup', end);
  els.stage.addEventListener('pointercancel', end);

  // ---- 専用ボタン ----
  const btn = (el: HTMLElement, lane: Lane) => {
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add('down');
      h.onLane({ lane, realT: eventTime(e), source: 'button' });
    });
    const up = () => el.classList.remove('down');
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', up);
  };
  btn(els.btnL, 0);
  btn(els.btnR, 1);

  // ---- 誤操作の抑止：ダブルタップ拡大・長押しメニュー・ゲーム部分のスクロール ----
  const noDefault = (e: Event) => e.preventDefault();
  for (const el of [els.stage, els.btnL, els.btnR]) el.addEventListener('touchstart', noDefault, { passive: false });
  document.addEventListener('gesturestart', noDefault, { passive: false } as AddEventListenerOptions);
  els.stage.addEventListener('contextmenu', noDefault);
  els.stage.addEventListener('dblclick', noDefault);
}
