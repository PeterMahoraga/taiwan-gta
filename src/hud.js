// Pure HUD rules (legacy HTML port), shared by main.js and tools/acceptance.mjs.
// Landmark line: name + distance on ONE line; <10 km one decimal, >=10 km integer.
export const fmtKm = km => km < 10 ? km.toFixed(1) + ' km' : Math.round(km) + ' km';
export const landmarkLine = (name, km) => `${name} ${fmtKm(km)}`;
// Wanted stars: 20% opacity + white when clean, bright yellow when wanted.
// r15 SA-style: while stars are being lost (police cannot see you, or the
// current star is mostly decayed) they FLASH -- pass {flashing:true, t}
// with t in seconds; solid yellow means police can see you right now.
export function wantedStyle(wanted, opts = {}){
  const w = Math.max(0, Math.min(5, Math.round(wanted)));
  const text = '★'.repeat(w) + '☆'.repeat(5 - w);
  if (!w) return { text, opacity: 0.2, color: '#ffffff', flashing: false };
  if (opts.flashing){
    const on = Math.floor((opts.t || 0) * 2.4) % 2 === 0;
    return { text, opacity: on ? 1 : 0.22,
             color: on ? '#ffd83d' : '#ffffff', flashing: true };
  }
  return { text, opacity: 1, color: '#ffd83d', flashing: false };
}
// Tutorial banner fades after 15 s or after the player moves 50 m.
export const tutorialShouldFade = (elapsedMs, movedM) => elapsedMs > 15000 || movedM > 50;
export const PROTAGONIST_LINES = ['主角：阿凱（退伍軍人）', 'C 切換・X 技能'];
export const moneyLine = money => '$ ' + String(Math.max(0, Math.round(money))).padStart(6, '0');
