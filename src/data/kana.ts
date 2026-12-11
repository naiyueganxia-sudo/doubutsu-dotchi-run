/** ひらがな → カタカナ（ぁ〜ゖ を ァ〜ヶ へ。長音符などはそのまま） */
export function hiraToKata(s: string): string {
  return s.replace(/[ぁ-ゖ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}

/** ひらがなと長音符だけ */
export const HIRAGANA_RE = /^[ぁ-ゖー]+$/;
/** カタカナと長音符だけ */
export const KATAKANA_RE = /^[ァ-ヶー]+$/;
