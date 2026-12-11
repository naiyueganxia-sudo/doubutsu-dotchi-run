import { PLAYTEST_PATTERNS, playtestReady } from '../app/playtest.ts';
import type { Settings } from '../app/settings.ts';
import { h } from './dom.ts';

/** 試遊パターンの選択（1回のタップで切替。準備中のパターンは押せない） */
export function playtestChips(s: Settings, onPick: () => void): HTMLElement {
  return h(
    'div',
    { class: 'chips two playtest' },
    ...PLAYTEST_PATTERNS.map((pt) => {
      const ready = playtestReady(pt);
      return h(
        'button',
        {
          type: 'button',
          class: `chip${s.playtest === pt.id ? ' on' : ''}`,
          disabled: !ready,
          'data-playtest': pt.id,
          onclick: () => {
            s.playtest = pt.id;
            onPick();
          },
        },
        `${pt.no} ${pt.label}`,
        h('small', {}, ready ? pt.note : `${pt.note}・準備中`),
      );
    }),
  );
}
