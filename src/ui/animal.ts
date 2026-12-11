import type { Settings } from '../app/settings.ts';
import { paintAnimalCard } from '../render/animal.ts';
import { ANIMAL_CHOICES, animalName, type AnimalId } from '../render/animals.ts';
import { h } from './dom.ts';

/** 動物の正面の小さな絵（id が null なら「おまかせ」の？） */
export function animalCard(id: AnimalId | null, w: number, hgt: number, cls = 'animal-card'): HTMLCanvasElement {
  const c = h('canvas', { class: cls, 'aria-hidden': 'true' }) as HTMLCanvasElement;
  paintAnimalCard(c, w, hgt, id);
  return c;
}

/**
 * 正体を隠した動物（待ち画面で、始まるまでほかの参加者の動物を見せないとき。見た目は仮）。
 * だれでも同じ形の影（丸い頭と丸い耳）に「？」。動物ごとの耳の形などで見分けがつかないようにする
 */
export function mysteryCard(w: number, hgt: number, cls = 'animal-card'): HTMLCanvasElement {
  const c = h('canvas', { class: `${cls} mystery`, 'aria-hidden': 'true' }) as HTMLCanvasElement;
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  c.width = Math.round(w * dpr);
  c.height = Math.round(hgt * dpr);
  c.style.width = `${w}px`;
  c.style.height = `${hgt}px`;
  const g = c.getContext('2d');
  if (!g) return c;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = Math.min(w / 2.6, hgt / 3.0);
  const cx = w / 2;
  const cy = hgt / 2 + r * 0.2;
  g.fillStyle = 'rgba(40,30,20,0.18)';
  g.beginPath();
  g.ellipse(cx, hgt - r * 0.3, r * 0.95, r * 0.28, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#5b5088';
  for (const sx of [-1, 1]) {
    g.beginPath();
    g.arc(cx + sx * r * 0.72, cy - r * 0.78, r * 0.36, 0, Math.PI * 2);
    g.fill();
  }
  g.beginPath();
  g.arc(cx, cy, r * 1.02, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = `900 ${Math.round(r * 1.15)}px "Hiragino Maru Gothic ProN", "BIZ UDPGothic", "Yu Gothic UI", "Meiryo", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('？', cx, cy + r * 0.06);
  return c;
}

/** 動物の選択（おまかせ＋12種類。1回のタップで切替、見た目だけで性能差なし） */
export function animalPicker(s: Settings, onPick: () => void): HTMLElement {
  return h(
    'div',
    { class: 'animal-grid', role: 'radiogroup', 'aria-label': '動物' },
    ...ANIMAL_CHOICES.map((id) => {
      const on = s.animal === id;
      return h(
        'button',
        {
          type: 'button',
          class: `animal-chip${on ? ' on' : ''}`,
          role: 'radio',
          'aria-checked': on ? 'true' : 'false',
          'data-animal': id,
          'aria-label': id === 'omakase' ? 'おまかせ' : animalName(id),
          onclick: () => {
            s.animal = id;
            onPick();
          },
        },
        animalCard(id === 'omakase' ? null : id, 44, 44),
        h('small', {}, id === 'omakase' ? 'おまかせ' : animalName(id)),
      );
    }),
  );
}
