// A mixed-language reading estimate. Korean syllables and other CJK characters take
// one unit each; Latin words are read as words rather than individual letters.
export function readingSeconds(text = "") {
  const cjk = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
  const syllables = text.match(cjk)?.length ?? 0;
  const words = text.replace(cjk, " ").match(/[\p{Letter}\p{Number}]+/gu)?.length ?? 0;
  return 0.3 + syllables / 7 + words / 3;
}
