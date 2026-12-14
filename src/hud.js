// Pure HUD rules (legacy HTML port), shared by main.js and tools/acceptance.mjs.
// Landmark line: name + distance on ONE line; <10 km one decimal, >=10 km integer.
export const fmtKm = km => km < 10 ? km.toFixed(1) + ' km' : Math.round(km) + ' km';
export const landmarkLine = (name, km) => `${name} ${fmtKm(km)}`;
// Wanted stars: 20% opacity + white when clean, bright yellow when wanted.
export function wantedStyle(wanted){
  const w = Math.max(0, Math.min(5, Math.round(wanted)));
  return { text: '★'.repeat(w) + '☆'.repeat(5 - w),
           opacity: w ? 1 : 0.2, color: w ? '#ffd83d' : '#ffffff' };
}
// Tutorial banner fades after 15 s or after the player moves 50 m.
export const tutorialShouldFade = (elapsedMs, movedM) => elapsedMs > 15000 || movedM > 50;
export const PROTAGONIST_LINES = ['主角：阿凱（退伍軍人）', 'C 切換・X 技能'];
export const moneyLine = money => '$ ' + String(Math.max(0, Math.round(money))).padStart(6, '0');
