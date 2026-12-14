// Minimal reader for OpenStreetMap .osm.pbf files (no npm packages needed).
// Format: https://wiki.openstreetmap.org/wiki/PBF_Format
//   readPbf(path, { node(id, lat, lon, tags), way(id, tags, refs), relation(id, tags, members) })
// Callbacks are optional; a missing one skips that element type cheaply.
// tags: plain object, or null when the element has none. refs: array of node ids.
// members: [{ type: 'node'|'way'|'relation', ref, role }].
// Node/way/relation ids stay below 2^53, so plain numbers are exact.
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

class PB {
  constructor(buf, pos = 0, end = buf.length) { this.b = buf; this.p = pos; this.e = end; }
  more() { return this.p < this.e; }
  varint() {
    const b = this.b; let x = 0, mul = 1, c;
    do { c = b[this.p++]; x += (c & 0x7f) * mul; mul *= 128; } while (c & 0x80);
    return x;
  }
  svarint() { const v = this.varint(); return v % 2 === 1 ? -(v + 1) / 2 : v / 2; }
  key() { const k = this.varint(); return [Math.floor(k / 8), k & 7]; }
  bytes() { const n = this.varint(); const s = this.p; this.p += n; return [s, s + n]; }
  skip(wt) {
    if (wt === 0) this.varint();
    else if (wt === 1) this.p += 8;
    else if (wt === 2) { const n = this.varint(); this.p += n; }
    else if (wt === 5) this.p += 4;
    else throw new Error('bad wire type ' + wt);
  }
  // packed repeated varints in [s,e)
  packed(s, e, signed, delta) {
    const out = []; const save = this.p, saveE = this.e; this.p = s; this.e = e;
    let acc = 0;
    while (this.p < e) { let v = signed ? this.svarint() : this.varint(); if (delta) { acc += v; v = acc; } out.push(v); }
    this.p = save; this.e = saveE; return out;
  }
}
const td = new TextDecoder();

function decodeBlock(buf, cb) {
  const pb = new PB(buf);
  const strings = []; const groups = [];
  let gran = 100, latOff = 0, lonOff = 0;
  while (pb.more()) {
    const [f, wt] = pb.key();
    if (f === 1 && wt === 2) {
      const [s, e] = pb.bytes(); const st = new PB(buf, s, e);
      while (st.more()) { const [f2, w2] = st.key(); if (f2 === 1) { const [a, b] = st.bytes(); strings.push(td.decode(buf.subarray(a, b))); } else st.skip(w2); }
    } else if (f === 2 && wt === 2) groups.push(pb.bytes());
    else if (f === 17) gran = pb.varint();
    else if (f === 19) latOff = pb.varint();
    else if (f === 20) lonOff = pb.varint();
    else pb.skip(wt);
  }
  const tagsOf = (keys, vals) => { if (!keys.length) return null; const t = {}; for (let i = 0; i < keys.length; i++) t[strings[keys[i]]] = strings[vals[i]]; return t; };
  for (const [gs, ge] of groups) {
    const g = new PB(buf, gs, ge);
    while (g.more()) {
      const [f, wt] = g.key();
      if (wt !== 2) { g.skip(wt); continue; }
      const [s, e] = g.bytes();
      if (f === 2 && cb.node) { // DenseNodes
        const d = new PB(buf, s, e); let ids = [], lats = [], lons = [], kv = [];
        while (d.more()) {
          const [f2, w2] = d.key();
          if (f2 === 1) { const [a, b] = d.bytes(); ids = d.packed(a, b, true, true); }
          else if (f2 === 8) { const [a, b] = d.bytes(); lats = d.packed(a, b, true, true); }
          else if (f2 === 9) { const [a, b] = d.bytes(); lons = d.packed(a, b, true, true); }
          else if (f2 === 10) { const [a, b] = d.bytes(); kv = d.packed(a, b, false, false); }
          else d.skip(w2);
        }
        let k = 0;
        for (let i = 0; i < ids.length; i++) {
          let tags = null;
          if (kv.length) { while (kv[k] !== 0) { (tags || (tags = {}))[strings[kv[k]]] = strings[kv[k + 1]]; k += 2; } k++; }
          cb.node(ids[i], 1e-9 * (latOff + gran * lats[i]), 1e-9 * (lonOff + gran * lons[i]), tags);
        }
      } else if (f === 1 && cb.node) { // plain Node (rare)
        const n = new PB(buf, s, e); let id = 0, lat = 0, lon = 0, keys = [], vals = [];
        while (n.more()) { const [f2, w2] = n.key();
          if (f2 === 1) id = n.svarint(); else if (f2 === 8) lat = n.svarint(); else if (f2 === 9) lon = n.svarint();
          else if (f2 === 2) { const [a, b] = n.bytes(); keys = n.packed(a, b, false, false); }
          else if (f2 === 3) { const [a, b] = n.bytes(); vals = n.packed(a, b, false, false); }
          else n.skip(w2); }
        cb.node(id, 1e-9 * (latOff + gran * lat), 1e-9 * (lonOff + gran * lon), tagsOf(keys, vals));
      } else if (f === 3 && cb.way) {
        const w = new PB(buf, s, e); let id = 0, keys = [], vals = [], refs = [];
        while (w.more()) { const [f2, w2] = w.key();
          if (f2 === 1) id = w.varint();
          else if (f2 === 2) { const [a, b] = w.bytes(); keys = w.packed(a, b, false, false); }
          else if (f2 === 3) { const [a, b] = w.bytes(); vals = w.packed(a, b, false, false); }
          else if (f2 === 8) { const [a, b] = w.bytes(); refs = w.packed(a, b, true, true); }
          else w.skip(w2); }
        cb.way(id, tagsOf(keys, vals), refs);
      } else if (f === 4 && cb.relation) {
        const r = new PB(buf, s, e); let id = 0, keys = [], vals = [], roles = [], mem = [], types = [];
        while (r.more()) { const [f2, w2] = r.key();
          if (f2 === 1) id = r.varint();
          else if (f2 === 2) { const [a, b] = r.bytes(); keys = r.packed(a, b, false, false); }
          else if (f2 === 3) { const [a, b] = r.bytes(); vals = r.packed(a, b, false, false); }
          else if (f2 === 8) { const [a, b] = r.bytes(); roles = r.packed(a, b, false, false); }
          else if (f2 === 9) { const [a, b] = r.bytes(); mem = r.packed(a, b, true, true); }
          else if (f2 === 10) { const [a, b] = r.bytes(); types = r.packed(a, b, false, false); }
          else r.skip(w2); }
        const T = ['node', 'way', 'relation'];
        cb.relation(id, tagsOf(keys, vals), mem.map((ref, i) => ({ type: T[types[i]], ref, role: strings[roles[i]] })));
      }
    }
  }
}

export function readPbf(path, cb, progress) {
  const fd = openSync(path, 'r'); const size = fstatSync(fd).size;
  let pos = 0; const lenBuf = Buffer.alloc(4);
  try {
    while (pos < size) {
      readSync(fd, lenBuf, 0, 4, pos); pos += 4;
      const hl = lenBuf.readUInt32BE(0);
      const hb = Buffer.alloc(hl); readSync(fd, hb, 0, hl, pos); pos += hl;
      const h = new PB(hb); let type = '', dsize = 0;
      while (h.more()) { const [f, wt] = h.key(); if (f === 1) { const [a, b] = h.bytes(); type = td.decode(hb.subarray(a, b)); } else if (f === 3) dsize = h.varint(); else h.skip(wt); }
      const blob = Buffer.alloc(dsize); readSync(fd, blob, 0, dsize, pos); pos += dsize;
      if (type !== 'OSMData') continue;
      const bp = new PB(blob); let data = null;
      while (bp.more()) { const [f, wt] = bp.key();
        if (f === 1) { const [a, b] = bp.bytes(); data = blob.subarray(a, b); }
        else if (f === 3) { const [a, b] = bp.bytes(); data = inflateSync(blob.subarray(a, b)); }
        else bp.skip(wt); }
      if (data) decodeBlock(data, cb);
      if (progress) progress(pos / size);
    }
  } finally { closeSync(fd); }
}
