// node tools/test-cheats.mjs : SA-style cheat codes (src/cheats.js matcher;
// effects live in src/main.js applyCheat and are verified in production by
// tools/shots-r16.mjs with real key input).
import { CHEATS, CheatMatcher, CHEAT_HELP } from '../src/cheats.js';
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

function type(m, str, t0 = 0, step = 0.12){
  let hit = null;
  [...str].forEach((ch, i) => { const h = m.feed(ch, t0 + i * step); if (h) hit = h; });
  return hit;
}

// every code in the table fires its cheat, lower case included
{
  let all = true; const bad = [];
  for (const c of CHEATS) for (const code of c.codes){
    const m = new CheatMatcher();
    const hit = type(m, code.toLowerCase());
    if (!hit || hit.id !== c.id){ all = false; bad.push(code); }
  }
  ok(all, `all ${CHEATS.reduce((n, c) => n + c.codes.length, 0)} codes fire (${CHEATS.length} cheats)` +
    (bad.length ? ' bad: ' + bad.join(',') : ''));
}
// Peter's named ones, SA aliases included
{
  const m = new CheatMatcher();
  ok(type(m, 'FIGHTER').id === 'fighter', 'FIGHTER summons the fighter');
  ok(type(m, 'JUMPJET', 5).id === 'fighter', 'JUMPJET (SA) also summons the fighter');
  ok(type(m, 'NOSTAR', 10).id === 'nostar', 'NOSTAR clears stars');
  ok(type(m, 'AEZAKMI', 15).id === 'nostar', 'AEZAKMI (SA) clears stars');
}
// typing amid other letters still matches by suffix; buffer clears on hit
{
  const m = new CheatMatcher();
  const hit = type(m, 'WASDWASDFIGHTER');
  ok(hit && hit.id === 'fighter' && m.buf === '', 'code typed after WASD movement still fires, buffer cleared');
  ok(type(m, 'FIGHTER', 3).id === 'fighter' && m.count === 2, 'typing it again fires again');
}
// same code cannot double-fire inside 0.8 s (held/repeated letters)
{
  const m = new CheatMatcher();
  type(m, 'MONEY', 0, 0.02);
  const again = type(m, 'MONEY', 0.3, 0.02);
  ok(!again && m.count === 1, 'MONEY twice inside 0.8 s fires once');
  ok(type(m, 'MONEY', 2, 0.02).id === 'money', 'MONEY after the cooldown fires');
}
// stale typing is not a code: letters minutes apart never combine
{
  const m = new CheatMatcher();
  let hit = null;
  [...'FIGHTER'].forEach((ch, i) => { hit = m.feed(ch, i * 10) || hit; });
  ok(!hit, 'F-I-G-H-T-E-R ten seconds apart: no cheat');
}
// longest match wins and action-key swallowing data is right
{
  const m = new CheatMatcher();
  type(m, 'HELICOPTE', 0);
  ok(m.continuesCode('R', 1.1), 'HELICOPTE+R continues a code (main swallows the R)');
  const m2 = new CheatMatcher();
  type(m2, 'HELICOPT', 0);
  ok(m2.continuesCode('E', 1.0), 'HELICOPT+E continues a code (E must not enter a car)');
  const m3 = new CheatMatcher();
  ok(!m3.continuesCode('M', 0), 'a lone M is not swallowed (map still opens)');
  type(m3, 'DAYT', 0);
  ok(m3.continuesCode('I', 0.6) && !m3.continuesCode('Z', 0.6),
    'DAYT+I continues DAYTIME, DAYT+Z does not');
  const m4 = new CheatMatcher();
  ok(type(m4, 'NOSTAR').id === 'nostar', 'NOSTAR beats the STAR inside STARUP');
}
// non-letters ignored; help text lists the headline codes
{
  const m = new CheatMatcher();
  ok(m.feed('1', 0) === null && m.feed(' ', 0) === null && m.buf === '',
    'digits/space ignored');
  ok(CHEAT_HELP.includes('FIGHTER') && CHEAT_HELP.includes('NOSTAR'),
    'help line lists FIGHTER/NOSTAR for the loading screen');
}
console.log(fail ? 'SOME FAILED' : 'ALL PASS'); process.exit(fail ? 1 : 0);
