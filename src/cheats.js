// SA-style cheat codes (r16, Peter: 「加入一些 cheat code 可以召喚戰鬥機、
// 消除星星等等」). Type the code during play -- no menu -- and the effect
// fires with a HUD toast. This module is pure logic (code table + suffix
// matcher) so tools/test-cheats.mjs can run it in node; src/main.js owns
// the effects. Memorable English codes first, SA classics as aliases.
//
// Matching: keep the last 24 letters typed; a code fires when the buffer
// ENDS with it (longest match wins, so NOSTAR beats STAR). The buffer is
// cleared on a hit so one typing cannot double-fire, and the same code
// cannot re-fire inside 0.8 s. Movement keys are letters too (WASD), so
// codes were chosen to not be plausible WASD/E/R/C/T sequences; typing a
// code while walking still walks you, exactly like SA.

export const CHEATS = [
  { id: 'fighter',    codes: ['FIGHTER', 'JUMPJET'],            label: '召喚戰鬥機' },
  { id: 'heli',       codes: ['HELICOPTER', 'COPTER', 'OHDUDE'],          label: '召喚直升機' },
  { id: 'nostar',     codes: ['NOSTAR', 'AEZAKMI'],             label: '消除通緝星星' },
  { id: 'fullhealth', codes: ['FULLHEALTH'],                    label: '滿血＋護甲' },
  { id: 'hesoyam',    codes: ['HESOYAM'],                       label: '滿血＋護甲＋$250,000' },
  { id: 'money',      codes: ['MONEY', 'CASH'],                 label: '金錢 +$10,000' },
  { id: 'weapons',    codes: ['WEAPONS', 'LXGIWYL'],            label: '武器彈藥全滿' },
  { id: 'sportscar',  codes: ['SPORTSCAR', 'VROCKPOKEY'],       label: '召喚跑車' },
  { id: 'motorbike',  codes: ['MOTORBIKE', 'SCOOTER'],          label: '召喚機車' },
  { id: 'tank',       codes: ['TANK', 'AIWPRTON'],              label: '召喚坦克' },
  { id: 'godmode',    codes: ['GODMODE', 'BAGUVIX'],            label: '無敵模式（開／關）' },
  { id: 'nopolice',   codes: ['NOPOLICE', 'NEVERWANTED'],       label: '警察不追（開／關）' },
  { id: 'repair',     codes: ['REPAIR', 'FIXCAR'],              label: '修好車輛' },
  { id: 'day',        codes: ['DAYTIME'],                       label: '切換白天' },
  { id: 'night',      codes: ['NIGHTTIME'],                     label: '切換夜晚' },
  { id: 'starup',     codes: ['STARUP', 'TURNUPTHEHEAT'],       label: '通緝 +1 星' },
];

// flat [code, cheat] sorted longest-first for suffix matching
const TABLE = CHEATS.flatMap(c => c.codes.map(code => [code, c]))
  .sort((a, b) => b[0].length - a[0].length);

export class CheatMatcher {
  constructor(){
    this.buf = '';
    this.lastFire = {};   // id -> time (s) of last activation
    this.count = 0;       // total activations this session
    this.lastT = -99;     // time of the last letter fed
  }
  // is buf+letter the start of some code? main uses this to swallow the
  // action keys inside a code being typed (the E in HELICOPTER must not
  // enter a car, the M in ...TIME must not open the map)
  continuesCode(letter, now = 0){
    if (!letter || !/^[a-zA-Z]$/.test(letter)) return false;
    if (!this.buf || now - this.lastT > 3) return false;
    const s = this.buf + letter.toUpperCase();
    return TABLE.some(([code]) => code.startsWith(s));
  }
  // feed one typed letter (any case); now = seconds. Returns the cheat
  // definition when a code completes, else null.
  feed(letter, now = 0){
    if (!letter || !/^[a-zA-Z]$/.test(letter)) return null;
    if (now - this.lastT > 4) this.buf = '';   // stale typing is not a code
    this.lastT = now;
    this.buf = (this.buf + letter.toUpperCase()).slice(-24);
    for (const [code, cheat] of TABLE){
      if (!this.buf.endsWith(code)) continue;
      if (now - (this.lastFire[cheat.id] ?? -99) < 0.8) return null;
      this.lastFire[cheat.id] = now;
      this.buf = '';
      this.count++;
      return cheat;
    }
    return null;
  }
  reset(){ this.buf = ''; }
}

// one-line list for the loading screen / settings help
export const CHEAT_HELP =
  '作弊碼（直接打字）：FIGHTER 戰鬥機・NOSTAR 消星・FULLHEALTH 滿血護甲・' +
  'MONEY 給錢・WEAPONS 彈藥・SPORTSCAR 跑車・MOTORBIKE 機車・TANK 坦克・' +
  'HELICOPTER 直升機・GODMODE 無敵・NOPOLICE 警察不追・REPAIR 修車・' +
  'DAYTIME/NIGHTTIME 時間・STARUP 加星（SA 經典碼 JUMPJET/AEZAKMI/HESOYAM 等也通）';
