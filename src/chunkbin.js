// Binary chunk format TGC1 (compact replacement for per-chunk JSON).
// Layout (little-endian):
//   magic 'TGC1', u32 version, i32 cx, i32 cz,
//   u32 nBuildings, nRoads, nWater, nGreen, nPois
//   building: u32 id, u8 typeCode, f32 levels(-1=null), f32 height(-1=null),
//             u16 nPts, f32 x,z * nPts          (absolute metres, NTUT origin)
//   road:     u32 id, u8 highwayCode, u8 flags(1 bridge,2 tunnel,4 oneway),
//             i8 layer, u16 nPts, f32 x,z * nPts
//   water/green: u32 id, u8 kind(0 polygon,1 polyline), u16 nPts, f32 pts
//   poi:      u32 id, u8 kindCode, f32 x, f32 z
// Names live in data/names.json (id -> name), loaded once.
export const BUILDING_TYPES=['yes','apartments','residential','commercial','office','retail',
  'industrial','warehouse','school','university','hospital','hotel','parking','temple','church',
  'public','government','house','dormitory','train_station','transportation','roof','service',
  'construction','kindergarten','guardhouse','garage','bungalow','sports_hall','other'];
export const HIGHWAY_TYPES=['motorway','trunk','primary','secondary','tertiary','residential',
  'unclassified','service','living_street','pedestrian','footway','path','cycleway','steps','other'];
// POI kind codes are indices into this list and are baked into the shipped
// .bin chunks: never reorder or insert (append-only would also break the
// code() fallback to the last entry). 'restaurant'/'bank'/'pharmacy' have
// codes since the format was defined, but the shipped chunks contain none
// of them (fetch-osm did not query them until r15); they only appear after
// a re-fetch + build-chunks. Until then poiInteriors sites those shops
// procedurally at runtime and prefers real POIs when they exist.
export const POI_KINDS=['convenience','school','university','station','subway_entrance','restaurant',
  'cafe','bank','hospital','pharmacy','parking','park','other'];
const code=(list,v)=>{ const i=list.indexOf(v); return i<0?list.length-1:i; };

export function encodeChunk(cx,cz,chunk){
  const parts=[]; let size=4+4+4+4+20;
  const bld=chunk.buildings||[], roads=chunk.roads||[], water=chunk.water||[],
        green=chunk.green||[], pois=chunk.pois||[];
  for(const b of bld) size+=4+1+4+4+2+b.polygon.length*8;
  for(const r of roads) size+=4+1+1+1+2+(r.polyline||r.points).length*8;
  for(const w of [...water,...green]) size+=4+1+2+((w.polygon||w.polyline)||[]).length*8;
  size+=pois.length*(4+1+8);
  const buf=new ArrayBuffer(size), dv=new DataView(buf); let o=0;
  const u8=v=>{ dv.setUint8(o,v); o+=1; }, i8=v=>{ dv.setInt8(o,v); o+=1; };
  const u16=v=>{ dv.setUint16(o,v,true); o+=2; }, u32=v=>{ dv.setUint32(o,v>>>0,true); o+=4; };
  const i32=v=>{ dv.setInt32(o,v,true); o+=4; }, f32=v=>{ dv.setFloat32(o,v,true); o+=4; };
  for(const ch of 'TGC1') u8(ch.charCodeAt(0));
  u32(1); i32(cx); i32(cz);
  u32(bld.length); u32(roads.length); u32(water.length); u32(green.length); u32(pois.length);
  const pts=list=>{ u16(Math.min(65535,list.length));
    for(const p of list){ f32(p[0]); f32(p[1]); } };
  for(const b of bld){ u32(b.id); u8(code(BUILDING_TYPES,b.building));
    f32(b.levels??-1); f32(b.height??-1); pts(b.polygon); }
  for(const r of roads){ u32(r.id); u8(code(HIGHWAY_TYPES,r.highway));
    u8((r.bridge?1:0)|(r.tunnel?2:0)|(r.oneway?4:0)); i8(r.layer??0);
    pts(r.polyline||r.points); }
  for(const w of [...water,...green]){ u32(w.id); u8(w.polygon?0:1);
    pts(w.polygon||w.polyline||[]); }
  for(const p of pois){ u32(p.id); u8(code(POI_KINDS,p.kind||p.amenity||p.shop||'other'));
    const pt=p.point||[p.x,p.z]; f32(pt[0]); f32(pt[1]); }
  return new Uint8Array(buf,0,o);
}

export function decodeChunk(buffer){
  const dv=new DataView(buffer); let o=0;
  const magic=String.fromCharCode(...[0,1,2,3].map(i=>dv.getUint8(i))); o=4;
  if(magic!=='TGC1') throw new Error('bad chunk magic '+magic);
  const u8=()=>dv.getUint8(o++), i8=()=>dv.getInt8(o++);
  const u16=()=>{ const v=dv.getUint16(o,true); o+=2; return v; };
  const u32=()=>{ const v=dv.getUint32(o,true); o+=4; return v; };
  const i32=()=>{ const v=dv.getInt32(o,true); o+=4; return v; };
  const f32=()=>{ const v=dv.getFloat32(o,true); o+=4; return v; };
  const version=u32(), cx=i32(), cz=i32();
  const [nb,nr,nw,ng,np]=[u32(),u32(),u32(),u32(),u32()];
  const pts=()=>{ const n=u16(), out=[]; for(let i=0;i<n;i++) out.push([f32(),f32()]); return out; };
  const buildings=[],roads=[],water=[],green=[],pois=[];
  for(let i=0;i<nb;i++){ const id=u32(),type=BUILDING_TYPES[u8()];
    const levels=f32(),height=f32(),polygon=pts();
    buildings.push({id,building:type,levels:levels<0?null:levels,
      height:height<0?null:height,polygon}); }
  for(let i=0;i<nr;i++){ const id=u32(),highway=HIGHWAY_TYPES[u8()],flags=u8(),layer=i8();
    roads.push({id,highway,bridge:!!(flags&1),tunnel:!!(flags&2),oneway:!!(flags&4),
      layer,polyline:pts()}); }
  const area=(list,n)=>{ for(let i=0;i<n;i++){ const id=u32(),kind=u8(),p=pts();
    list.push(kind===0?{id,polygon:p}:{id,polyline:p}); } };
  area(water,nw); area(green,ng);
  for(let i=0;i<np;i++){ const id=u32(),kind=POI_KINDS[u8()];
    pois.push({id,kind,point:[f32(),f32()]}); }
  return {version,cx,cz,buildings,roads,water,green,pois};
}
