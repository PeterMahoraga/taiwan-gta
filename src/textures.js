import * as THREE from 'three';
// Procedural hand-painted-look textures (self-made, no external assets).
// Building facades: 20 Taiwan archetypes x 4 variants packed into ONE
// texture atlas (8 cols x 10 rows of 256px tiles) so every building in a
// chunk shares a single material -> draw calls stay low. A matching
// emissive atlas carries lit windows for night.
function canvasTex(w,h,draw,repeat=true){
  if(typeof document==='undefined') return null; // headless acceptance tests
  const cv=document.createElement('canvas'); cv.width=w; cv.height=h;
  draw(cv.getContext('2d'),w,h);
  const t=new THREE.CanvasTexture(cv);
  // three clamps anisotropy to the renderer's cap at upload, so asking for
  // more than the GPU has is safe; 8 keeps grazing-angle ground/walls sharp
  t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=8;
  if(repeat){ t.wrapS=t.wrapT=THREE.RepeatWrapping; }
  return t;
}
let seed=7; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647; };
const srand=s=>{ seed=(s*16807)%2147483647||12345; };
function grime(g,w,h,n=260,alpha=0.16,ox=0,oy=0){
  for(let i=0;i<n;i++){ g.fillStyle=`rgba(${40+rnd()*60|0},${35+rnd()*50|0},${25+rnd()*40|0},${rnd()*alpha})`;
    g.fillRect(ox+rnd()*w,oy+rnd()*h,2+rnd()*26,2+rnd()*40); }
  for(let i=0;i<26;i++){ const x=ox+rnd()*w; const gr=g.createLinearGradient(x,oy,x,oy+h);
    gr.addColorStop(0,'rgba(50,48,40,0.22)'); gr.addColorStop(1,'rgba(50,48,40,0)');
    g.fillStyle=gr; g.fillRect(x,oy+rnd()*h*0.4,2+rnd()*5,h*0.6); }
}
export const ARCHETYPES=[
  {name:'白磁磚騎樓公寓',base:'#e8e2d4',tile:'#cfc6b2',win:'#33424f',bars:1,ac:.6,arcade:1,sign:.7},
  {name:'米色磁磚公寓',base:'#ddd2ba',tile:'#c2b294',win:'#3a3f45',bars:1,ac:.55,arcade:1,sign:.5},
  {name:'灰馬賽克公寓',base:'#b9bcbe',tile:'#9aa0a4',win:'#2e3d4a',bars:1,ac:.5,arcade:0,sign:.3},
  {name:'清水模辦公大樓',base:'#a9a49a',tile:'#8f8a80',win:'#2c3844',bars:0,ac:.15,arcade:0,sign:.2,glass:.5},
  {name:'玻璃帷幕高樓',base:'#7fa3b8',tile:'#5d8299',win:'#bfe0f2',bars:0,ac:0,arcade:0,sign:.1,glass:1},
  {name:'老舊水泥公寓',base:'#c9b8a4',tile:'#a8947c',win:'#40382e',bars:1,ac:.65,arcade:1,sign:.45,dirty:1.6},
  {name:'透天紅磚厝',base:'#a9604c',tile:'#8d4a38',win:'#2f2a28',bars:1,ac:.4,arcade:0,sign:.15},
  {name:'騎樓商店公寓',base:'#d8c9a8',tile:'#bfa87e',win:'#37424a',bars:1,ac:.6,arcade:1,sign:.95,shop:1},
  {name:'校舍',base:'#e3d9c2',tile:'#c9bb9c',win:'#3d4c55',bars:0,ac:.35,arcade:0,sign:0,band:'#8a4a3a'},
  {name:'醫院機關',base:'#dfe4e2',tile:'#bcc6c2',win:'#33505e',bars:0,ac:.2,arcade:0,sign:.15,band:'#2e7a8a'},
  {name:'飯店',base:'#cbb59a',tile:'#b09674',win:'#2e3a48',bars:0,ac:.1,arcade:0,sign:.5,glass:.45},
  {name:'百貨商場',base:'#b8c4cc',tile:'#94a6b2',win:'#cfe8f4',bars:0,ac:0,arcade:0,sign:.8,glass:.8,shop:1},
  {name:'市場',base:'#c4b49a',tile:'#a89478',win:'#4a4038',bars:1,ac:.3,arcade:1,sign:.9,shop:1,dirty:1.4},
  {name:'廟宇附屬建物',base:'#b85a44',tile:'#96462f',win:'#33241e',bars:1,ac:.25,arcade:0,sign:.4,band:'#c46a24'},
  {name:'工廠倉庫',base:'#9aa2a6',tile:'#7e888e',win:'#3a444c',bars:1,ac:.2,arcade:0,sign:.1,dirty:1.3},
  {name:'停車塔',base:'#b4b8ba',tile:'#92989c',win:'#22282e',bars:0,ac:0,arcade:0,sign:.2,open:1},
  {name:'豪宅大樓',base:'#d6cfc0',tile:'#bcae96',win:'#26343f',bars:0,ac:.08,arcade:0,sign:.05,glass:.55,balcony:1},
  {name:'老公寓鐵窗',base:'#cfc0aa',tile:'#b2a084',win:'#38322c',bars:1,ac:.75,arcade:1,sign:.4,dirty:1.8,balcony:1},
  {name:'鐵皮加蓋透天',base:'#c8b294',tile:'#a8906e',win:'#36302a',bars:1,ac:.5,arcade:0,sign:.25,roofshed:1},
  {name:'捷運公共設施',base:'#c2ccd2',tile:'#9fb2bc',win:'#2c4454',bars:0,ac:.1,arcade:0,sign:.6,glass:.6,band:'#007a6e'},
];
const VARIANTS=[
  {tint:'rgba(255,255,255,0)',grime:1},{tint:'rgba(120,90,50,0.10)',grime:1.5},
  {tint:'rgba(70,90,120,0.10)',grime:0.7},{tint:'rgba(90,70,40,0.16)',grime:2.1},
];
// One tile covers 3 bays x 6 storeys = 10.8 m x 19.2 m of wall, so a square
// 256 px tile gave only ~13 px/m vertically and close walls smeared (r14).
// Tiles are now 320x512 (~30 px/m both ways, 2.3x the vertical density);
// 10x8 of them is 3200x4096, inside the 4096 texture cap of weak GPUs.
// The emissive atlas shares the same normalised tile rects at half size.
export const ATLAS_COLS=10, ATLAS_ROWS=8, TILE_W=320, TILE_H=512, TILE=TILE_W;
export function atlasTileUV(archetype,variant){
  const idx=(archetype%20)*4+(variant%4);
  const col=idx%ATLAS_COLS, row=Math.floor(idx/ATLAS_COLS);
  const padU=2/(ATLAS_COLS*TILE_W), padV=2/(ATLAS_ROWS*TILE_H);
  return {u0:col/ATLAS_COLS+padU,u1:(col+1)/ATLAS_COLS-padU,
          v0:1-(row+1)/ATLAS_ROWS+padV,v1:1-row/ATLAS_ROWS-padV};
}
// Draw one archetype tile into (ox,oy,tw,th). All sizes scale from the old
// 256 px square design (sx horizontally, sy vertically) so the window
// proportions in metres are unchanged, just sampled finer.
const SIGN_BANDS=['#8a3a34','#33506e','#2e6e5a','#a8642e','#5c4a72','#74624a'];
function drawFacade(g,ox,oy,tw,th,arch,variant,emissive){
  const f=ARCHETYPES[arch%20], v=VARIANTS[variant%4];
  const sx=tw/256, sy=th/256;
  srand(1000+arch*131+variant*17);
  const floors=6, fh=th/floors;
  if(emissive){ g.fillStyle='#000'; g.fillRect(ox,oy,tw,th); }
  else{
    g.fillStyle=f.base; g.fillRect(ox,oy,tw,th);
    // tile grout: ~0.6 m courses both ways, dark enough to read up close
    g.strokeStyle=f.tile; g.lineWidth=Math.max(1,1.2*sx);
    for(let y=0;y<=th;y+=th/32){ g.beginPath(); g.moveTo(ox,oy+y); g.lineTo(ox+tw,oy+y); g.stroke(); }
    for(let x=0;x<=tw;x+=tw/16){ g.beginPath(); g.moveTo(ox+x,oy); g.lineTo(ox+x,oy+th); g.stroke(); }
    if(f.band){ g.fillStyle=f.band; g.fillRect(ox,oy,tw,10*sy); g.fillRect(ox,oy+th-14*sy,tw,14*sy); }
    g.fillStyle=v.tint; g.fillRect(ox,oy,tw,th);
    // ground floor: a shop sign band + awning shadow, or the dark recess of
    // a 騎樓 arcade, so the street level does not read as one more flat row
    const gy=oy+th-fh;
    if(f.shop){
      g.fillStyle=SIGN_BANDS[Math.floor(rnd()*SIGN_BANDS.length)];
      g.fillRect(ox,gy,tw,fh*0.17);
      g.fillStyle='rgba(255,250,238,0.85)';
      for(let i=0;i<5;i++) g.fillRect(ox+tw*(0.08+i*0.19),gy+fh*0.045,tw*0.11,fh*0.08);
      g.fillStyle='rgba(0,0,0,0.30)'; g.fillRect(ox,gy+fh*0.17,tw,fh*0.05);
    } else if(f.arcade){
      const gr=g.createLinearGradient(0,gy,0,oy+th);
      gr.addColorStop(0,'rgba(28,24,18,0.55)'); gr.addColorStop(0.25,'rgba(28,24,18,0.34)');
      gr.addColorStop(1,'rgba(28,24,18,0.16)');
      g.fillStyle=gr; g.fillRect(ox,gy,tw,fh);
    } else {
      g.fillStyle='rgba(0,0,0,0.18)'; g.fillRect(ox,oy+th-fh*0.16,tw,fh*0.16); // plinth grime
    }
  }
  for(let fl=0;fl<floors;fl++){
    const ground=fl===floors-1;
    const y=oy+fl*fh+fh*(ground&&f.shop?0.30:0.2);
    for(let i=0;i<3;i++){
      const x=ox+(14+i*(256/3))*sx, ww=(256/3-30)*sx, wh=fh*(ground&&f.shop?0.58:0.54);
      // every rnd() is consumed in both passes, so the emissive lit windows
      // land exactly on the diffuse windows
      const lit=rnd()<(ground&&f.shop?0.85:0.34), acRoll=rnd();
      if(emissive){
        if(lit){ g.fillStyle=ground&&f.shop?'#cfe8d8':'#ffca7a'; g.fillRect(x,y,ww,wh); }
        continue;
      }
      g.fillStyle='rgba(0,0,0,0.42)'; g.fillRect(x+3*sx,y+4*sy,ww,wh);   // reveal shadow
      g.fillStyle=f.open?'#20262c':(lit&&f.glass?'#a8cfe0':f.win); g.fillRect(x,y,ww,wh);
      if(f.glass){ g.fillStyle='rgba(255,255,255,0.28)';
        g.beginPath(); g.moveTo(x,y+wh); g.lineTo(x+ww*0.45,y); g.lineTo(x+ww*0.7,y); g.lineTo(x+ww*0.25,y+wh); g.fill(); }
      // frame, centre mullion and sill: the hard edges that keep a close
      // wall from reading as a blurred photograph of one
      g.strokeStyle='rgba(238,236,226,0.92)'; g.lineWidth=2.6*sx; g.strokeRect(x,y,ww,wh);
      g.lineWidth=1.8*sx; g.beginPath();
      g.moveTo(x+ww/2,y); g.lineTo(x+ww/2,y+wh);
      g.moveTo(x,y+wh*0.42); g.lineTo(x+ww,y+wh*0.42); g.stroke();
      g.fillStyle='rgba(0,0,0,0.30)'; g.fillRect(x-2*sx,y+wh+1.5*sy,ww+4*sx,3*sy);
      if(f.bars){ g.lineWidth=1.3*sx; g.strokeStyle='rgba(25,25,25,0.8)';
        for(let b=1;b<5;b++){ g.beginPath(); g.moveTo(x+b*ww/5,y); g.lineTo(x+b*ww/5,y+wh); g.stroke(); }
        g.beginPath(); g.moveTo(x,y+wh/2); g.lineTo(x+ww,y+wh/2); g.stroke(); }
      if(f.balcony&&!ground){ g.strokeStyle='rgba(40,40,40,0.7)'; g.lineWidth=2*sx;
        g.strokeRect(x-3*sx,y+wh-8*sy,ww+6*sx,10*sy); }
      if(acRoll<f.ac&&!ground){ g.fillStyle='#cfd2d0'; g.fillRect(x+ww-14*sx,y+wh+2*sy,24*sx,14*sy);
        g.fillStyle='rgba(0,0,0,0.4)'; g.fillRect(x+ww-11*sx,y+wh+5*sy,18*sx,8*sy);
        g.fillStyle='rgba(60,55,45,0.35)'; g.fillRect(x+ww-8*sx,y+wh+16*sy,5*sx,20*sy); }
    }
    if(!emissive){ g.fillStyle='rgba(0,0,0,0.20)'; g.fillRect(ox,oy+(fl+1)*fh-3*sy,tw,3*sy); }
  }
  if(!emissive) grime(g,tw,th,Math.round(150*v.grime*(f.dirty||1)),0.15,ox,oy);
}
let atlasCache=null;
export function buildingAtlas(){
  if(atlasCache) return atlasCache;
  const mk=(scale,emissive)=>canvasTex(ATLAS_COLS*TILE_W*scale,ATLAS_ROWS*TILE_H*scale,g=>{
    for(let a=0;a<20;a++) for(let v=0;v<4;v++){
      const idx=a*4+v, col=idx%ATLAS_COLS, row=Math.floor(idx/ATLAS_COLS);
      drawFacade(g,col*TILE_W*scale,row*TILE_H*scale,TILE_W*scale,TILE_H*scale,a,v,emissive);
    }
  },false);
  const map=mk(1,false), emissiveMap=mk(0.5,true);
  map.anisotropy=16; emissiveMap.anisotropy=8;
  atlasCache={map,emissiveMap};
  return atlasCache;
}
export function facadeTexture(variant=0,floors=5){
  return canvasTex(TILE_W,TILE_H*2,(g,w,h)=>{
    drawFacade(g,0,0,TILE_W,TILE_H,variant%20,Math.floor(variant/20)%4,false);
    drawFacade(g,0,TILE_H,TILE_W,TILE_H,variant%20,(Math.floor(variant/20)+1)%4,false);
  });
}
// Near-white ground detail (brightness only, ~0.8..1.0): fine aggregate
// noise, stains and 2x2 slab joints. Multiplied over vertex colours, so
// town/grass/airport ground keeps its land-cover colour but stops being a
// blank sheet at street level. Tileable by construction (wrapped blobs).
let detailCache=null;
export function detailTexture(){
  if(detailCache) return detailCache;
  const t=canvasTex(512,512,(g,w,h)=>{
    srand(2024); g.fillStyle='rgb(238,238,236)'; g.fillRect(0,0,w,h);
    for(let i=0;i<520;i++){ // soft stains, drawn wrapped so the tile repeats
      const x=rnd()*w,y=rnd()*h,r=14+rnd()*70,v=196+rnd()*52|0;
      for(const dx of [-w,0,w]) for(const dy of [-h,0,h]){
        const gr=g.createRadialGradient(x+dx,y+dy,1,x+dx,y+dy,r);
        gr.addColorStop(0,`rgba(${v},${v-2},${v-8},0.20)`); gr.addColorStop(1,'rgba(238,238,236,0)');
        g.fillStyle=gr; g.beginPath(); g.arc(x+dx,y+dy,r,0,7); g.fill();
      }
    }
    for(let i=0;i<9000;i++){ const v=150+rnd()*105|0;
      g.fillStyle=`rgba(${v},${v-2},${v-6},0.5)`; g.fillRect(rnd()*w,rnd()*h,1+rnd()*2,1+rnd()*2); }
    for(let i=0;i<700;i++){ const v=96+rnd()*60|0;   // dark aggregate / cracks
      g.fillStyle=`rgba(${v},${v-3},${v-8},0.45)`; g.fillRect(rnd()*w,rnd()*h,1+rnd()*7,1); }
    g.strokeStyle='rgba(70,68,62,0.34)'; g.lineWidth=2;  // slab joints, 2 per tile
    for(let i=0;i<=2;i++){ g.beginPath(); g.moveTo(i*w/2,0); g.lineTo(i*w/2,h); g.stroke();
      g.beginPath(); g.moveTo(0,i*h/2); g.lineTo(w,i*h/2); g.stroke(); }
  });
  if(t) t.anisotropy=16;
  detailCache=t; return t;
}
// Flat concrete roof: grey screed in bays with tar joints and grey water
// stains (one grey per rectangle; coloured grime turned roofs pink/green).
// 512 px over a 10-16 m repeat so roofs hold up from a low helicopter.
export function roofTexture(){ return canvasTex(512,512,(g,w,h)=>{
  srand(99); g.fillStyle='#75726d'; g.fillRect(0,0,w,h);
  for(let i=0;i<64;i++){ const x=(i%8)*64, y=(i>>3)*64, v=106+rnd()*24|0;
    g.fillStyle=`rgb(${v},${v-1},${v-4})`; g.fillRect(x+2,y+2,60,60); }
  for(let i=0;i<320;i++){ const v=56+rnd()*42|0;
    g.fillStyle=`rgba(${v},${v},${v-3},${rnd()*0.13})`; g.fillRect(rnd()*w,rnd()*h,4+rnd()*56,4+rnd()*56); }
  for(let i=0;i<5200;i++){ const v=84+rnd()*76|0;
    g.fillStyle=`rgba(${v},${v},${v-3},0.25)`; g.fillRect(rnd()*w,rnd()*h,2,2); }
  g.strokeStyle='rgba(38,37,35,0.6)'; g.lineWidth=2.4;
  for(let i=0;i<=8;i++){ g.beginPath(); g.moveTo(i*64,0); g.lineTo(i*64,h); g.moveTo(0,i*64); g.lineTo(w,i*64); g.stroke(); }
});}
// Plain asphalt (fallback under the Poly Haven photo). No painted lines:
// markings are geometry, and baked lines tile across the carriageway
// wherever the UVs are world-space.
export function roadTexture(){ return canvasTex(512,512,(g,w,h)=>{
  srand(55); g.fillStyle='#313439'; g.fillRect(0,0,w,h); grime(g,w,h,900,0.2);
  for(let i=0;i<9000;i++){ const v=42+rnd()*72|0;
    g.fillStyle=`rgba(${v},${v+2},${v+6},0.5)`; g.fillRect(rnd()*w,rnd()*h,1+rnd()*2,1+rnd()*2); }
  for(let i=0;i<46;i++){ g.strokeStyle=`rgba(16,17,19,${0.25+rnd()*0.3})`; g.lineWidth=1+rnd()*1.6;
    let x=rnd()*w,y=rnd()*h; g.beginPath(); g.moveTo(x,y);
    for(let k=0;k<5;k++){ x+=(rnd()-0.5)*90; y+=(rnd()-0.5)*90; g.lineTo(x,y); } g.stroke(); }
});}
// Plain city concrete (base ground wherever OSM has no surface data).
export function concreteTexture(){ return canvasTex(256,256,(g,w,h)=>{
  g.fillStyle='#8f8c86'; g.fillRect(0,0,w,h);
  for(let i=0;i<2600;i++){ const v=110+rnd()*50|0;
    g.fillStyle=`rgba(${v},${v-2},${v-6},0.35)`; g.fillRect(rnd()*w,rnd()*h,1+rnd()*2,1+rnd()*2); }
  grime(g,w,h,60,0.08);
  g.strokeStyle='rgba(60,58,54,0.45)'; g.lineWidth=2;
  g.beginPath(); g.moveTo(0,1); g.lineTo(w,1); g.moveTo(1,0); g.lineTo(1,h); g.stroke();
}); }
export function sidewalkTexture(){ return canvasTex(256,256,(g,w,h)=>{
  // r15: warm mid-grey slabs (was #a8a49b, washed white at noon under
  // the paving tint); aggregate speckle + darker joints keep the
  // hand-painted SA read instead of a flat sheet
  srand(66); g.fillStyle='#847f73'; g.fillRect(0,0,w,h); grime(g,w,h,420,0.22);
  for(let i=0;i<5200;i++){ const v=86+rnd()*74|0;
    g.fillStyle=`rgba(${v},${v-3},${v-9},0.5)`; g.fillRect(rnd()*w,rnd()*h,1+rnd()*2,1+rnd()*2); }
  g.strokeStyle='rgba(38,36,32,0.55)'; g.lineWidth=2;
  for(let i=0;i<=4;i++){ g.beginPath();g.moveTo(i*64,0);g.lineTo(i*64,h);g.stroke();
    g.beginPath();g.moveTo(0,i*64);g.lineTo(w,i*64);g.stroke(); }
});}
export function grassTexture(){ return canvasTex(256,256,(g,w,h)=>{
  srand(77); g.fillStyle='#5d7d3c'; g.fillRect(0,0,w,h);
  for(let i=0;i<2600;i++){ g.fillStyle=`rgba(${50+rnd()*70|0},${95+rnd()*80|0},${30+rnd()*40|0},0.7)`;
    g.fillRect(rnd()*w,rnd()*h,2,3+rnd()*5); }
});}
export function signTexture(text,bg='#c33',fg='#fff'){ return canvasTex(128,512,(g,w,h)=>{
  srand(text.length*31+bg.length); g.fillStyle=bg; g.fillRect(0,0,w,h);
  g.strokeStyle=fg; g.lineWidth=6; g.strokeRect(6,6,w-12,h-12);
  g.fillStyle=fg; g.font='bold 62px "Microsoft JhengHei",sans-serif'; g.textAlign='center';
  [...text].slice(0,6).forEach((ch,i)=>g.fillText(ch,w/2,92+i*78));
  grime(g,w,h,90,0.12);
},false);}
const SIGN_WORDS=['牛肉麵','機車行','藥局','早餐店','旅館','檳榔','茶飲','便當','理髮','五金行','書局','診所'];
const SIGN_COLORS=['#b03030','#2456a8','#1d8a5f','#e07a1d','#6a3a8a','#1d7a3a','#c25a8a','#8a5a1d'];
let signAtlasCache=null;
export function signAtlas(){
  if(signAtlasCache) return signAtlasCache;
  const map=canvasTex(128*12,512,(g)=>{
    SIGN_WORDS.forEach((word,i)=>{
      const ox=i*128; srand(400+i*13);
      g.fillStyle=SIGN_COLORS[i%SIGN_COLORS.length]; g.fillRect(ox,0,128,512);
      g.strokeStyle='#fff'; g.lineWidth=6; g.strokeRect(ox+6,6,116,500);
      g.fillStyle='#fff'; g.font='bold 58px "Microsoft JhengHei",sans-serif'; g.textAlign='center';
      [...word].forEach((ch,j)=>g.fillText(ch,ox+64,92+j*78));
      grime(g,128,512,70,0.12,ox,0);
    });
  },false);
  signAtlasCache={map,count:12};
  return signAtlasCache;
}
export function shopTexture(){ return canvasTex(512,256,(g,w,h)=>{
  srand(88); g.fillStyle='#f4f1e6'; g.fillRect(0,0,w,h);
  g.fillStyle='#1d8a5f'; g.fillRect(0,0,w,64); g.fillStyle='#e86a2a'; g.fillRect(0,64,w,18);
  g.fillStyle='#fff'; g.font='bold 42px "Microsoft JhengHei",sans-serif'; g.textAlign='center';
  g.fillText('全家福便利商店',w/2,46);
  for(let i=0;i<4;i++){ g.fillStyle='rgba(70,110,130,0.85)'; g.fillRect(24+i*122,104,104,128);
    g.strokeStyle='#888'; g.strokeRect(24+i*122,104,104,128); }
  grime(g,w,h,140,0.1);
},false);}
export function glowTexture(){ return canvasTex(128,128,(g)=>{
  const gr=g.createRadialGradient(64,64,2,64,64,62);
  gr.addColorStop(0,'rgba(255,240,200,1)'); gr.addColorStop(0.35,'rgba(255,210,130,0.55)');
  gr.addColorStop(1,'rgba(255,190,90,0)'); g.fillStyle=gr; g.fillRect(0,0,128,128);
},false);}
export const FACADE_NAMES=ARCHETYPES.map(f=>f.name);
// Forest canopy seen from above, grey (brightness only; the hill's vertex
// colour gives the green). Tileable: every crown is also drawn shifted by
// the tile size. userData.mean = mean linear brightness, so the shader can
// divide by it and keep the hill's average colour.
let canopyCache=null;
export function canopyTexture(){
  if(canopyCache!==null) return canopyCache;
  const t=canvasTex(512,512,(g,w,h)=>{
    srand(4242); g.fillStyle='rgb(70,70,70)'; g.fillRect(0,0,w,h);
    for(let i=0;i<1100;i++){
      const x=rnd()*w, y=rnd()*h, r=7+rnd()*15, b=95+rnd()*90;
      for(const dx of [-w,0,w]) for(const dy of [-h,0,h]){
        const cx=x+dx, cy=y+dy; if(cx<-r||cx>w+r||cy<-r||cy>h+r) continue;
        const gr=g.createRadialGradient(cx-r*0.35,cy-r*0.4,r*0.1,cx,cy,r);
        gr.addColorStop(0,`rgb(${b+40|0},${b+40|0},${b+40|0})`); gr.addColorStop(0.7,`rgb(${b|0},${b|0},${b|0})`);
        gr.addColorStop(1,'rgb(40,40,40)');
        g.fillStyle=gr; g.beginPath(); g.arc(cx,cy,r,0,7); g.fill();
      }
    }
  });
  if(t){
    const d=t.image.getContext('2d').getImageData(0,0,512,512).data; let s=0;
    for(let i=0;i<d.length;i+=4){ const v=d[i]/255; s+=v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4); }
    t.userData.mean=s/(d.length/4);
  }
  canopyCache=t; return t;
}
