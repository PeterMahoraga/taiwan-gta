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
  t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=4;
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
export const ATLAS_COLS=8, ATLAS_ROWS=10, TILE=256;
export function atlasTileUV(archetype,variant){
  const idx=(archetype%20)*4+(variant%4);
  const col=idx%ATLAS_COLS, row=Math.floor(idx/ATLAS_COLS);
  const pad=1.5/(ATLAS_COLS*TILE);
  return {u0:col/ATLAS_COLS+pad,u1:(col+1)/ATLAS_COLS-pad,
          v0:1-(row+1)/ATLAS_ROWS+pad,v1:1-row/ATLAS_ROWS-pad};
}
function drawFacade(g,ox,oy,size,arch,variant,emissive){
  const f=ARCHETYPES[arch%20], v=VARIANTS[variant%4];
  srand(1000+arch*131+variant*17);
  const floors=6, fh=size/floors;
  if(emissive){ g.fillStyle='#000'; g.fillRect(ox,oy,size,size); }
  else{
    g.fillStyle=f.base; g.fillRect(ox,oy,size,size);
    g.strokeStyle=f.tile; g.lineWidth=1;
    for(let y=0;y<=size;y+=8){ g.beginPath(); g.moveTo(ox,oy+y); g.lineTo(ox+size,oy+y); g.stroke(); }
    for(let x=0;x<=size;x+=16){ g.beginPath(); g.moveTo(ox+x,oy); g.lineTo(ox+x,oy+size); g.stroke(); }
    if(f.band){ g.fillStyle=f.band; g.fillRect(ox,oy,size,10); g.fillRect(ox,oy+size-14,size,14); }
    g.fillStyle=v.tint; g.fillRect(ox,oy,size,size);
  }
  for(let fl=0;fl<floors;fl++){
    const y=oy+fl*fh+fh*0.2, ground=fl===floors-1;
    for(let i=0;i<3;i++){
      const x=ox+14+i*(size/3), ww=size/3-30, wh=fh*(ground&&f.shop?0.72:0.54);
      const lit=rnd()<(ground&&f.shop?0.85:0.34);
      if(emissive){
        if(lit){ g.fillStyle=ground&&f.shop?'#cfe8d8':'#ffca7a'; g.fillRect(x,y,ww,wh); }
        continue;
      }
      g.fillStyle='rgba(0,0,0,0.35)'; g.fillRect(x+3,y+4,ww,wh);
      g.fillStyle=f.open?'#20262c':(lit&&f.glass?'#a8cfe0':f.win); g.fillRect(x,y,ww,wh);
      if(f.glass){ g.fillStyle='rgba(255,255,255,0.28)';
        g.beginPath(); g.moveTo(x,y+wh); g.lineTo(x+ww*0.45,y); g.lineTo(x+ww*0.7,y); g.lineTo(x+ww*0.25,y+wh); g.fill(); }
      g.strokeStyle='rgba(232,230,220,0.85)'; g.lineWidth=2.5; g.strokeRect(x,y,ww,wh);
      if(f.bars){ g.lineWidth=1.3; g.strokeStyle='rgba(25,25,25,0.8)';
        for(let b=1;b<5;b++){ g.beginPath(); g.moveTo(x+b*ww/5,y); g.lineTo(x+b*ww/5,y+wh); g.stroke(); }
        g.beginPath(); g.moveTo(x,y+wh/2); g.lineTo(x+ww,y+wh/2); g.stroke(); }
      if(f.balcony&&!ground){ g.strokeStyle='rgba(40,40,40,0.7)'; g.lineWidth=2;
        g.strokeRect(x-3,y+wh-8,ww+6,10); }
      if(rnd()<f.ac){ g.fillStyle='#cfd2d0'; g.fillRect(x+ww-14,y+wh+2,24,14);
        g.fillStyle='rgba(0,0,0,0.4)'; g.fillRect(x+ww-11,y+wh+5,18,8);
        g.fillStyle='rgba(60,55,45,0.35)'; g.fillRect(x+ww-8,y+wh+16,5,20); }
    }
    if(!emissive){ g.fillStyle='rgba(0,0,0,0.16)'; g.fillRect(ox,oy+(fl+1)*fh-3,size,3); }
  }
  if(!emissive) grime(g,size,size,Math.round(150*v.grime*(f.dirty||1)),0.15,ox,oy);
}
let atlasCache=null;
export function buildingAtlas(){
  if(atlasCache) return atlasCache;
  const W=ATLAS_COLS*TILE,H=ATLAS_ROWS*TILE;
  const mk=emissive=>canvasTex(W,H,g=>{
    for(let a=0;a<20;a++) for(let v=0;v<4;v++){
      const idx=a*4+v, col=idx%ATLAS_COLS, row=Math.floor(idx/ATLAS_COLS);
      drawFacade(g,col*TILE,row*TILE,TILE,a,v,emissive);
    }
  },false);
  const map=mk(false), emissiveMap=mk(true);
  map.anisotropy=8; emissiveMap.anisotropy=4;
  atlasCache={map,emissiveMap};
  return atlasCache;
}
export function facadeTexture(variant=0,floors=5){
  return canvasTex(256,512,(g,w,h)=>{
    drawFacade(g,0,0,256,variant%20,Math.floor(variant/20)%4,false);
    drawFacade(g,0,256,256,variant%20,(Math.floor(variant/20)+1)%4,false);
  });
}
// Flat concrete roof (16 m per repeat): grey screed in 2 m bays with tar
// joints and grey water stains. The stains are one grey per rectangle: the
// coloured grime used on facades turned roofs pink and green in the light.
export function roofTexture(){ return canvasTex(256,256,(g,w,h)=>{
  srand(99); g.fillStyle='#7b7975'; g.fillRect(0,0,w,h);
  for(let i=0;i<64;i++){ const x=(i%8)*32, y=(i>>3)*32, v=112+rnd()*22|0;
    g.fillStyle=`rgb(${v},${v-1},${v-4})`; g.fillRect(x+1,y+1,30,30); }
  for(let i=0;i<260;i++){ const v=60+rnd()*40|0;
    g.fillStyle=`rgba(${v},${v},${v-3},${rnd()*0.12})`; g.fillRect(rnd()*w,rnd()*h,3+rnd()*30,3+rnd()*30); }
  for(let i=0;i<1800;i++){ const v=90+rnd()*70|0;
    g.fillStyle=`rgba(${v},${v},${v-3},0.25)`; g.fillRect(rnd()*w,rnd()*h,1,1); }
  g.strokeStyle='rgba(40,40,38,0.55)'; g.lineWidth=1.2;
  for(let i=0;i<=8;i++){ g.beginPath(); g.moveTo(i*32,0); g.lineTo(i*32,h); g.moveTo(0,i*32); g.lineTo(w,i*32); g.stroke(); }
});}
export function roadTexture(){ return canvasTex(256,256,(g,w,h)=>{
  srand(55); g.fillStyle='#34373b'; g.fillRect(0,0,w,h); grime(g,w,h,700,0.2);
  g.fillStyle='rgba(255,255,255,0.85)'; g.fillRect(6,0,5,h); g.fillRect(w-11,0,5,h);
  g.fillStyle='rgba(255,210,80,0.9)'; for(let y=8;y<h;y+=64) g.fillRect(w/2-3,y,6,34);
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
  srand(66); g.fillStyle='#a8a49b'; g.fillRect(0,0,w,h); grime(g,w,h,300,0.16);
  g.strokeStyle='rgba(0,0,0,0.3)'; for(let i=0;i<=4;i++){ g.beginPath();g.moveTo(i*64,0);g.lineTo(i*64,h);g.stroke();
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
// Neutral ground detail (linear data, mean ~0.5): speckles and soft patches that
// break up the flat land-cover colours near the camera. Multiplied by 2 in the shader.
export function groundDetailTexture(){
  const t=canvasTex(256,256,(g,w,h)=>{
    srand(91); g.fillStyle='rgb(128,128,128)'; g.fillRect(0,0,w,h);
    for(let i=0;i<90;i++){ const v=rnd()<0.5?100:156, r=8+rnd()*26, px=rnd()*w, py=rnd()*h;
      const gr=g.createRadialGradient(0,0,0,0,0,r); gr.addColorStop(0,`rgba(${v},${v},${v},0.35)`); gr.addColorStop(1,`rgba(${v},${v},${v},0)`);
      for(const ox of [-w,0,w]) for(const oy of [-h,0,h]){ g.save(); g.translate(ox+px,oy+py); g.fillStyle=gr; g.fillRect(-r,-r,2*r,2*r); g.restore(); } }
    for(let i=0;i<9000;i++){ const v=90+rnd()*76|0; g.fillStyle=`rgba(${v},${v},${v},0.5)`; g.fillRect(rnd()*w,rnd()*h,1+rnd()*2,1+rnd()*2); }
  });
  if(t){ t.colorSpace=THREE.NoColorSpace; }
  return t;
}
