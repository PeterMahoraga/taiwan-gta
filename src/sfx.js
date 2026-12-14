// Sound effects synthesised here with the Web Audio API (no sound files):
// gunshots, punches, bullet hits, explosions, a reload click. The audio
// context starts on the first click or key press (browser rule).
let ctx = null, master = null, noise = null;
export function unlockAudio(){
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  ctx = new AC(); master = ctx.createGain(); master.gain.value = 0.55; master.connect(ctx.destination);
  const len = ctx.sampleRate * 1.5, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  noise = b;
}
function burst({ dur, gain, f0, f1 = f0, q = 0.8, type = 'bandpass', at = 0, vol = 1 }){
  const t = ctx.currentTime + at, src = ctx.createBufferSource(); src.buffer = noise;
  const flt = ctx.createBiquadFilter(); flt.type = type; flt.Q.value = q;
  flt.frequency.setValueAtTime(f0, t); flt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(gain * vol, t); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
  src.connect(flt); flt.connect(g); g.connect(master); src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02);
}
function thump(f0, f1, dur, gain, vol = 1){
  const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(gain * vol, t); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}
// vol: 0..1 from distance
export const sfx = {
  shot(kind, vol = 1){
    if (!ctx) return;
    if (kind === 'smg') { burst({ dur: 0.09, gain: 0.9, f0: 2400, f1: 500, q: 0.6, vol }); thump(150, 50, 0.08, 0.7, vol); }
    else { burst({ dur: 0.16, gain: 1.0, f0: 3000, f1: 380, q: 0.5, vol }); thump(130, 40, 0.14, 0.9, vol); burst({ dur: 0.35, gain: 0.18, f0: 900, f1: 200, q: 0.4, at: 0.03, vol }); }
  },
  punch(vol = 1){ if (!ctx) return; burst({ dur: 0.08, gain: 0.7, f0: 600, f1: 120, q: 1.2, vol }); thump(110, 50, 0.08, 0.6, vol); },
  swing(){ if (!ctx) return; burst({ dur: 0.12, gain: 0.12, f0: 1200, f1: 400, q: 2 }); },
  hit(kind, vol = 1){
    if (!ctx) return;
    if (kind === 'metal') burst({ dur: 0.12, gain: 0.35, f0: 3800, f1: 1800, q: 6, vol });
    else if (kind === 'blood') burst({ dur: 0.07, gain: 0.3, f0: 500, f1: 200, q: 1, vol });
    else burst({ dur: 0.06, gain: 0.25, f0: 1800, f1: 700, q: 1.5, vol });
  },
  explosion(vol = 1){
    if (!ctx) return;
    burst({ dur: 1.6, gain: 1.4, f0: 900, f1: 60, q: 0.4, type: 'lowpass', vol });
    thump(80, 25, 0.9, 1.2, vol);
    burst({ dur: 0.25, gain: 0.8, f0: 2500, f1: 600, q: 0.5, vol });
  },
  reload(){ if (!ctx) return; burst({ dur: 0.04, gain: 0.3, f0: 2500, q: 4 }); burst({ dur: 0.05, gain: 0.35, f0: 1600, q: 4, at: 0.35 }); },
  empty(){ if (!ctx) return; burst({ dur: 0.03, gain: 0.25, f0: 3200, q: 5 }); },
};
