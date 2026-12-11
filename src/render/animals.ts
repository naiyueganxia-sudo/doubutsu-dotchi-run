/**
 * 動物の種類（見た目だけ。性能差なし）。DOM・Canvas 非依存のデータ。
 * 指示書 55行目：12種類案・希望1種類またはおまかせを保存・同一プレイ中は固定・キャラ抽選は問題用乱数と分離。
 * デザインは丸を組み合わせたオリジナル（既存のゲーム・キャラクターに寄せない）。
 */

export type AnimalId = 'shiba' | 'cat' | 'rabbit' | 'bear' | 'panda' | 'penguin' | 'hamster' | 'fox' | 'sheep' | 'pig' | 'frog' | 'chick';

/** 保存する希望（1種類 or おまかせ） */
export type AnimalChoice = AnimalId | 'omakase';

export type EarKind = 'pointy' | 'round' | 'long' | 'floppy' | 'side' | 'bumps' | 'none';
export type TailKind = 'curl' | 'long' | 'puff' | 'stub' | 'fluffy' | 'pig' | 'none';
export type MuzzleKind = 'muzzle' | 'whisker' | 'nose' | 'beak' | 'snout' | 'smile';

export interface AnimalDesign {
  id: AnimalId;
  name: string;
  /** からだ・頭 */
  fur: string;
  /** 足・模様 */
  dark: string;
  /** おなか・口まわり・しっぽの先 */
  light: string;
  outline: string;
  /** 頭だけ別の色（ひつじ） */
  head?: string;
  ear: EarKind;
  earScale?: number;
  earColor?: string;
  earInner?: string;
  /** 耳の先だけ濃い色（きつね） */
  earTip?: string;
  tail: TailKind;
  tailColor?: string;
  muzzle: MuzzleKind;
  /** くちばしの色 */
  beak?: string;
  /** 正面のおなか（light の色） */
  belly?: boolean;
  feet?: string;
  /** 横の手・ひれ・つばさ */
  arms?: string;
  pattern?: 'stripes' | 'spots' | 'saddle' | 'panda';
  topper?: 'tuft' | 'wool';
  body?: 'wool';
  eyePatch?: string;
  /** 正面の顔の白い部分（ペンギン） */
  faceMask?: string;
}

const PINK = '#ffb3c1';

export const ANIMALS: readonly AnimalDesign[] = [
  { id: 'shiba', name: 'しばいぬ', fur: '#f2a65a', dark: '#d9843a', light: '#fff1dc', outline: '#6b3f1f', ear: 'pointy', earInner: PINK, tail: 'curl', muzzle: 'muzzle', belly: true },
  { id: 'cat', name: 'ねこ', fur: '#aaa4bd', dark: '#7a7392', light: '#f1edf8', outline: '#48425a', ear: 'pointy', earScale: 0.9, earInner: PINK, tail: 'long', muzzle: 'whisker', belly: true, pattern: 'stripes' },
  { id: 'rabbit', name: 'うさぎ', fur: '#fbf7f2', dark: '#e6dbd0', light: '#ffffff', outline: '#7a6a60', ear: 'long', earInner: PINK, tail: 'puff', muzzle: 'whisker' },
  { id: 'bear', name: 'くま', fur: '#a8714a', dark: '#865533', light: '#e6c29a', outline: '#4f2f1a', ear: 'round', earInner: '#e6c29a', tail: 'stub', muzzle: 'muzzle', belly: true },
  { id: 'panda', name: 'パンダ', fur: '#fbfbf6', dark: '#34313a', light: '#ffffff', outline: '#34313a', ear: 'round', earColor: '#34313a', tail: 'stub', muzzle: 'muzzle', feet: '#34313a', pattern: 'panda', eyePatch: '#34313a' },
  { id: 'penguin', name: 'ペンギン', fur: '#3d4c70', dark: '#2b3652', light: '#ffffff', outline: '#1f2638', ear: 'none', tail: 'stub', tailColor: '#2b3652', muzzle: 'beak', beak: '#ffa23a', belly: true, feet: '#ffa23a', arms: '#3d4c70', faceMask: '#ffffff' },
  { id: 'hamster', name: 'ハムスター', fur: '#eab878', dark: '#c98f4c', light: '#fffaf0', outline: '#7a4f25', ear: 'round', earScale: 0.72, earInner: '#ffc2c8', tail: 'none', muzzle: 'muzzle', belly: true, feet: '#ffc2c8', pattern: 'saddle' },
  { id: 'fox', name: 'きつね', fur: '#f07a3a', dark: '#3a2a2a', light: '#fff6ea', outline: '#6b2e12', ear: 'pointy', earScale: 1.22, earInner: '#fff6ea', earTip: '#3a2a2a', tail: 'fluffy', muzzle: 'muzzle', belly: true },
  { id: 'sheep', name: 'ひつじ', fur: '#fff5dc', dark: '#5e4b42', light: '#fffdf5', outline: '#5e4b42', head: '#8c7668', ear: 'side', earInner: PINK, tail: 'stub', muzzle: 'nose', body: 'wool', topper: 'wool' },
  { id: 'pig', name: 'ぶた', fur: '#ffb8c8', dark: '#ee8aa4', light: '#ffd8e1', outline: '#8a3c52', ear: 'floppy', tail: 'pig', muzzle: 'snout' },
  { id: 'frog', name: 'かえる', fur: '#80cf6c', dark: '#4f9e46', light: '#ddf5be', outline: '#2f5e2a', ear: 'bumps', tail: 'none', muzzle: 'smile', belly: true, pattern: 'spots' },
  { id: 'chick', name: 'ひよこ', fur: '#ffd84a', dark: '#f0b92a', light: '#fff3b0', outline: '#8a6a10', ear: 'none', tail: 'none', muzzle: 'beak', beak: '#ff9d2e', feet: '#ff9d2e', arms: '#f6c63a', topper: 'tuft' },
];

export const ANIMAL_IDS: readonly AnimalId[] = ANIMALS.map((a) => a.id);
export const ANIMAL_CHOICES: readonly AnimalChoice[] = ['omakase', ...ANIMAL_IDS];

export function animalDesign(id: AnimalId): AnimalDesign {
  return ANIMALS.find((a) => a.id === id) ?? ANIMALS[0];
}

export function animalName(id: AnimalId): string {
  return animalDesign(id).name;
}

/**
 * 希望から、そのプレイの動物を決める。おまかせは見た目用の乱数（rand、既定 Math.random）で選ぶ。
 * 問題の乱数（シード）とは別なので、出題・設定ハッシュ・自己ベストの区分には影響しない。
 */
export function resolveAnimal(choice: AnimalChoice, rand: () => number = Math.random): AnimalId {
  if (choice !== 'omakase') return choice;
  const i = Math.floor(rand() * ANIMAL_IDS.length);
  return ANIMAL_IDS[Math.min(ANIMAL_IDS.length - 1, Math.max(0, i))];
}
