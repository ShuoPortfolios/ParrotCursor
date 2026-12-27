// 鸚鵡的外型：品種參數、骨架求解、WebGL2 繪製。
//
// 座標（單位約為「鳥高 55」）：原點在兩腳之間的地面，Y 向上，+Z 是鳥的正前方，+X 是側面。
// 身體由距離場（SDF）圓融接合而成，每個像素沿正交視線前進找表面，再做兩階卡通上色。
// 所以任何角度、任何姿勢都是即時算出來的，沒有圖檔。
'use strict';

const Parrot = (globalThis.Parrot = {});

Parrot.ELEV = (22 * Math.PI) / 180; // 鏡頭俯角
Parrot.BOX = 168; // 畫布邊長涵蓋的單位數
Parrot.CENTER_V = 26; // 畫布中心落在腳底上方幾個單位

// ---- 品種 ---------------------------------------------------------------
// 幾何單位：半徑依序為左右、背腹、前後。
//   neck  脖子粗細；越接近頭的半徑，頭身越連成一團
//   tail  [長度, 寬度倍率]
//   vest  腹部花色：0 為往下漸層，1 為塞內加爾的 V 字背心
//   hood  1 表示整顆頭（含後腦）用 head 色，並在脖子有清楚的交界
//   mask  臉部遮罩（額、臉頰）用 face 色的強度
//   collar 頸圈強度
//   cheek 腮紅強度
Parrot.SPECIES = {
  sun: {
    label: '金太陽',
    body: [17.4, 16.2, 15.6],
    chest: [16, 15, 12.8],
    head: [13.8, 12.2, 12.8],
    neck: 14.4,
    eye: 1.3,
    beak: 0.98,
    tail: [29, 1],
    wing: 0.86,
    vest: 0, hood: 0, mask: 1, collar: 0, cheek: 0.55,
    stand: { bodyY: 20.4, pitch: 50, head: [0, 39.4, 8.4], foot: 7.2 },
    color: {
      base: '#ffc41f', head: '#ffc41f', face: '#ff7a1c', belly: '#ff8d22', vent: '#ff8d22', collar: '#ffc41f',
      wingTop: '#ffcb2e', wingMid: '#3fa045', wingTip: '#2458ae',
      tailBase: '#6d9a35', tailTip: '#2a62ac',
      beak: '#37333a', foot: '#a18d86', ring: '#fbf6ea', iris: '#3a1d12', pupil: '#21100a', blush: '#f0523a',
    },
  },
  ringneck: {
    label: '黃色月輪',
    body: [16, 15, 16.2],
    chest: [14.8, 14, 12.8],
    head: [13.2, 11.8, 12.4],
    neck: 13,
    eye: 1.2,
    beak: 1.04,
    tail: [50, 0.8],
    wing: 0.98,
    vest: 0, hood: 0, mask: 0, collar: 1, cheek: 0.42, // 公鳥才有紅色頸圈
    stand: { bodyY: 20.8, pitch: 52, head: [0, 41, 8], foot: 6.6 },
    color: {
      base: '#ffe04a', head: '#ffe758', face: '#ffe758', belly: '#fff08c', vent: '#fff08c', collar: '#ee7f74',
      wingTop: '#ffdc3c', wingMid: '#ffe978', wingTip: '#fff8d2',
      tailBase: '#ffd83a', tailTip: '#fff3b0',
      beak: '#e2403a', foot: '#e0a79c', ring: '#fff6ee', iris: '#6a1f22', pupil: '#3a0d10', blush: '#ff8f5a',
    },
  },
  senegal: {
    label: '塞內加爾',
    body: [18.2, 17, 15.4],
    chest: [16.8, 15.6, 12.8],
    head: [14.8, 12.8, 13.4],
    neck: 15,
    eye: 1.24,
    beak: 1.02,
    tail: [16, 1.15],
    wing: 0.84,
    vest: 1, hood: 1, mask: 0, collar: 0, cheek: 0,
    stand: { bodyY: 20.6, pitch: 50, head: [0, 39.4, 8.6], foot: 7.6 },
    color: {
      base: '#4fae3d', head: '#7f838c', face: '#7f838c', belly: '#ffc526', vent: '#ff9420', collar: '#4fae3d',
      wingTop: '#48a43a', wingMid: '#3a8f38', wingTip: '#4d6b3a',
      tailBase: '#459a3a', tailTip: '#5b6f3c',
      beak: '#3a383f', foot: '#8d7d7a', ring: '#4b4c54', iris: '#ffd53d', pupil: '#17120f', blush: '#c77a80',
    },
  },
};

// ---- 小型線性代數（矩陣為 column-major 的 3x3） ---------------------------
const rad = Math.PI / 180;
const mul = (a, b) => {
  const o = new Array(9);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 3; r++)
      o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return o;
};
const apply = (m, v) => [
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const rotY = (a) => [Math.cos(a), 0, -Math.sin(a), 0, 1, 0, Math.sin(a), 0, Math.cos(a)];
const rotZ = (a) => [Math.cos(a), Math.sin(a), 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 1];
// 仰角為正時，前方軸朝上抬
const rise = (a) => [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)];
const frame = (yaw, elev, roll) => mul(rotY(yaw), mul(rotZ(roll), rise(elev)));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => a.map((v) => v / Math.hypot(...a));
const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
Object.assign(Parrot, { rad, mul, apply, add, frame });

// 喙的根部貼著頭的前緣。喙尖在頭部座標中的位置，啄的動作用它反推頭該在哪裡
const beakAt = (sp) => [0, -0.02 * sp.head[1], sp.head[2] * 0.76];
Parrot.beakTip = (sp) => add(beakAt(sp), [0, -7.3 * sp.beak, 5.7 * sp.beak]);

// 喙最前緣的位置，用在兩隻鳥喙碰喙
Parrot.beakFront = (sp) => add(beakAt(sp), [0, -1.6 * sp.beak, 8 * sp.beak]);

// ---- 姿勢 → 骨架 ----------------------------------------------------------
Parrot.solve = (pose, sp) => {
  const bodyO = [pose.bodyX, pose.bodyY, pose.bodyZ];
  const bodyR = frame(pose.yaw, pose.pitch, pose.roll);
  const at = (v) => add(bodyO, apply(bodyR, v));

  const wingO = [];
  const wingR = [];
  pose.wings.forEach((w, i) => {
    // 收起時貼著身側、翅尖往背後中線收攏；展開時翼展朝外，flap 為拍動角度
    const s = i ? -1 : 1, e = w.spread;
    const fold = frame(s * -0.2, 0.02, s * 0.3);
    const cf = Math.cos(w.flap), sf = Math.sin(w.flap);
    const span = unit(lerp3([-fold[6], -fold[7], -fold[8]], unit([s * cf, sf, -w.sweep]), e));
    const flat = lerp3([fold[0], fold[1], fold[2]], [-sf, s * cf, 0], e);
    const z = span.map((v) => -v);
    const d = dot(flat, z);
    const x = unit(flat.map((v, k) => v - d * z[k]));
    const [bx, by, bz] = sp.body, out = pose.puff * 0.7 * (1 - e);
    wingO.push(...at([s * (bx * (0.77 - 0.14 * e) + out), by * (0.36 + 0.2 * e), bz * (0.47 + 0.05 * e)]));
    wingR.push(...mul(bodyR, [...x, ...cross(z, x), ...z]));
  });

  const feet = pose.feet;
  return {
    yaw: pose.heading,
    bodyO,
    bodyR,
    neck: at([0, 1, sp.body[2] * 0.62]),
    headO: pose.head,
    headR: frame(pose.headYaw, -pose.headPitch, pose.headRoll),
    jaw: pose.jaw,
    lid: pose.lid,
    pin: pose.pin,
    puff: pose.puff,
    lift: pose.lift,
    ground: 1 - pose.aloft,
    swing: pose.swing,
    pivot: pose.pivot,
    spread: pose.wings.map((w) => w.spread),
    bend: pose.wings.map((w, i) => (i ? -w.bend : w.bend)),
    fan: pose.fan,
    tailO: at([0, sp.body[1] * 0.16, -sp.body[2] * 0.7]),
    tailR: frame(pose.yaw + pose.tailSide, pose.tailElev, pose.roll * 0.5),
    wingO,
    wingR,
    hip: feet.flatMap((f, i) => at([(i ? -0.44 : 0.44) * sp.body[0], -sp.body[1] * 0.66, -2.5])),
    foot: feet.flatMap((f) => [f.x, f.y + 1.4, f.z]),
    footR: feet.flatMap((f) => frame(f.yaw, f.pitch, 0)),
  };
};

// ---- 著色器 ---------------------------------------------------------------
const VERT = `#version 300 es
in vec2 a; out vec2 uv; void main(){ uv=a; gl_Position=vec4(a,0.,1.); }`;

const FRAG = `#version 300 es
precision highp float;
in vec2 uv; out vec4 outColor;
uniform float uHalf, uCenterV, uElev, uPx, uOutline, uShadow;
uniform mat3 uYaw;
uniform vec3 uBodyO, uNeck, uHeadO, uTailO;
uniform mat3 uBodyR, uHeadR, uTailR;
uniform vec3 uWingO[2], uHip[2], uFoot[2];
uniform mat3 uWingR[2], uFootR[2];
uniform float uJaw, uLid, uPin, uPuff, uLift, uSwing, uWing, uNeckR, uEye, uBeak, uVest, uHood, uMask, uCollar, uCheek, uFan;
uniform vec2 uTail, uPivot;
uniform float uSpread[2], uBend[2];
uniform vec3 uBody, uChest, uHead, uBeakO;
uniform vec3 cBase, cHead, cFace, cBelly, cVent, cCollar, cWingTop, cWingMid, cWingTip, cTailBase, cTailTip, cBeak, cFoot, cRing, cIris, cPupil, cBlush;

float smin(float a, float b, float k){ float h=max(k-abs(a-b),0.)/k; return min(a,b)-h*h*k*.25; }
float ell(vec3 p, vec3 r){ float a=length(p/r), b=length(p/(r*r)); return a*(a-1.)/max(b,1e-4); }
// 兩端半徑不同的膠囊
float cone(vec3 p, vec3 a, vec3 b, float r1, float r2){
  vec3 ba=b-a, pa=p-a; float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.);
  return length(pa-ba*h)-mix(r1,r2,h);
}

float dPlumage(vec3 p){
  vec3 b=(p-uBodyO)*uBodyR, h=(p-uHeadO)*uHeadR;
  float d=smin(ell(b,uBody), ell(b-vec3(0.,-1.6,4.5),uChest), 5.);
  d=smin(d, cone(p,uNeck,uHeadO,uNeckR,uNeckR*.82), 6.);
  for(int i=0;i<2;i++) d=smin(d, ell(p-uHip[i],vec3(4.4,4.6,4.8)), 5.);
  float hd=ell(h,uHead);
  hd=smin(hd, ell(h-uHead*vec3(0.,-.34,.34),uHead*vec3(.84,.66,.68)), 4.); // 臉頰
  return smin(d-uPuff,hd-uPuff*.35,4.);
}
// 翅膀的局部座標：-z 沿翼展到翅尖，+y 是後緣，x 是厚度。回傳時已除以展開倍率
vec3 wingAt(vec3 p, int i, out vec2 k){
  float s=uSpread[i];
  vec3 w=(p-uWingO[i])*uWingR[i];
  k=vec2(mix(1.,1.45,s), uWing*mix(1.,1.45,s)); // 弦寬、翼展倍率
  float z=w.z/k.y;
  w.x+=uBend[i]*z*z*.02;
  return w;
}
float dWing(vec3 p, int i){
  vec2 k; vec3 w=wingAt(p,i,k); float s=uSpread[i];
  float d=ell(w-vec3(0.,-1.2+2.4*s,-9.*k.y), vec3(2.8-.7*s,7.6*k.x,14.5*k.y));
  d=smin(d, ell(w-vec3(0.,.6-3.*s,-20.*k.y), vec3(1.7,3.7*k.x,10.*k.y)), 2.);
  if(s>.3) d=smin(d, ell(w-vec3(0.,3.6,-18.*k.y), vec3(1.5,4.*k.x,9.*k.y*s)), 1.2); // 展開的飛羽後排
  return d;
}
float dTail(vec3 p){
  vec3 t=(p-uTailO)*uTailR; float w=uTail.y*(1.+uFan);
  float d=ell(t+vec3(0.,0.,.30*uTail.x), vec3(5.4*w,2.3,.40*uTail.x));
  return smin(d, ell(t+vec3(0.,.3,.60*uTail.x), vec3(3.1*w,1.6,.44*uTail.x)), 1.5);
}
float dUpper(vec3 p){
  vec3 h=((p-uHeadO)*uHeadR-uBeakO)/uBeak;
  // 中線是一段 0~100 度的圓弧，粗細沿弧線平滑收到圓圓的喙尖，所以輪廓沒有轉角
  const float R=5.2;
  float a=clamp(atan(h.z-.8,h.y+R),0.,1.745), k=a/1.745;
  vec3 c=vec3(0.,R*cos(a)-R,R*sin(a)+.8);
  return length((h-c)*vec3(.9,1.,1.))*uBeak-mix(5.,1.2,k*(.55+.45*k))*uBeak;
}
float dLower(vec3 p){
  vec3 h=((p-uHeadO)*uHeadR-uBeakO)/uBeak-vec3(0.,-3.,0.); float c=cos(uJaw), s=sin(uJaw);
  h=vec3(h.x, c*h.y+s*h.z, c*h.z-s*h.y);
  return cone(h,vec3(0.,-1.,.4),vec3(0.,-1.8,2.4),2.7,1.7)*uBeak;
}
float dFoot(vec3 p){
  float d=1e3;
  for(int i=0;i<2;i++){
    d=min(d, cone(p,uHip[i],uFoot[i],2.4,1.5));
    vec3 f=(p-uFoot[i])*uFootR[i];
    f.x=abs(f.x); // 對趾足：兩趾向前、兩趾向後
    d=min(d, cone(f,vec3(0.),vec3(2.5,-.2,7.),1.5,1.));
    d=min(d, cone(f,vec3(0.),vec3(1.8,-.2,-4.2),1.4,.9));
  }
  return d;
}
float dBeak(vec3 p){ return min(dUpper(p),dLower(p)); }
float map(vec3 p){
  float d=smin(dPlumage(p), min(dWing(p,0),dWing(p,1)), 1.6);
  return min(d, min(dTail(p), min(dBeak(p),dFoot(p))));
}
vec3 normalAt(vec3 p){
  vec2 e=vec2(.12,-.12);
  return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));
}

// 羽緣的扇貝紋，讓色帶交界像一排羽毛而不是直線
float scallop(float x, float w){ float f=fract(x/w)-.5; return sqrt(max(0.,1.-4.*f*f))*w*.55; }

vec3 paint(vec3 p){
  float a=dPlumage(p), w0=dWing(p,0), w1=dWing(p,1), w=min(w0,w1), t=dTail(p), k=dBeak(p), f=dFoot(p);
  float m=min(min(a,w),min(t,min(k,f)));
  if(m==k) return dLower(p)<dUpper(p) ? cBeak*.78 : cBeak;
  if(m==f) return cFoot;
  if(m==t){
    vec3 q=(p-uTailO)*uTailR; float z=-q.z/uTail.x;
    vec3 c=mix(cTailBase,cTailTip,smoothstep(.42,.62,z+abs(q.x)*.02));
    return mix(c,c*.72,smoothstep(.35,.1,abs(q.x))*step(.12,z)*step(0.,q.y)); // 中央羽軸
  }
  if(m==w){
    int i=w0<w1?0:1; vec2 k; vec3 q=wingAt(p,i,k); float s=uSpread[i];
    float y=q.y/k.x, z=-q.z/k.y+max(y+2.,0.)*.7*s; // 展開時後緣也是飛羽色
    vec3 c=cWingTop;
    c=mix(c,cWingMid,smoothstep(-.25,.25,z-10.5+scallop(y,3.8)));
    c=mix(c,cWingTip,smoothstep(-.25,.25,z-18.+scallop(y+1.9,3.8)));
    float lines=step(12.,z)*smoothstep(.32,.12,abs(fract((y+z*.12)/2.6)-.5));
    c=mix(c,c*.78,lines);
    return mix(c,mix(c*.62,c,smoothstep(0.,.9,a-w)),smoothstep(3.,8.,z)); // 翅與身體的接縫，肩部融進身體
  }
  vec3 b=(p-uBodyO)*uBodyR, h=(p-uHeadO)*uHeadR;
  float dh=ell(h,uHead)-uPuff*.35, isHead=smoothstep(3.,-1.,dh);
  float grad=smoothstep(-2.,-8.,b.y)*smoothstep(11.,3.,b.z);
  float v=abs(b.x)*1.05-1.5-b.z+scallop(b.x+1.7,3.4)*.6; // 胸前綠色往下收成 V，兩側露出黃色背心
  float vest=smoothstep(-.35,.35,v)*smoothstep(.4,-.4,b.y+1.);
  vec3 c=mix(cBase,mix(cBelly,cVent,smoothstep(6.,-9.,b.z+abs(b.x)*.4)),mix(grad,vest,uVest));
  c=mix(c,cHead,mix(isHead,smoothstep(2.6,2.1,dh+scallop(b.x,3.)*.5),uHood));
  c=mix(c,cFace,smoothstep(-1.5,4.5,h.z-.35*h.y-1.)*isHead*uMask);
  c=mix(c,cBlush,smoothstep(3.3,2.6,length((h.yz-uHead.yz*vec2(-.60,.42))*vec2(1.2,1.)))*smoothstep(5.,8.,abs(h.x))*uCheek); // 腮紅：從側面投影，頭身怎麼融合都貼在表面
  if(uCollar>0.){ // 公鳥頸圈：從下巴沿臉頰下緣，往後上方斜切到後頸；前細後寬
    vec2 g=h.yz/uHead.yz; float z=g.y-.25, slope=1.36*z;
    float fray=.011*sin(b.x*2.3)+.012*sin(h.z*2.9+h.y*1.7); // 羽毛參差的邊
    float q=(g.x+.86-.68*z*z)/sqrt(1.+slope*slope), on=uCollar*smoothstep(7.,5.,dh);
    float back=smoothstep(.62,-.55,g.y), w=.082*back;
    c=mix(c,vec3(1.,.97,.86),on*smoothstep(.05,.01,abs(q-w-.03))*smoothstep(-.6,0.,g.y)*smoothstep(.95,.5,g.y)*.6); // 內緣淡白細線
    q+=fray;
    c=mix(c,cCollar,on*smoothstep(w+.012,w-.02,q)*smoothstep(-w-.05,-w+.02,q)*smoothstep(0.,.12,back));
  }
  // 眼睛
  vec3 e=uHead*vec3(sign(h.x)*.80,.09,.56);
  h=e+(h-e)/uEye; // 之後都以眼睛大小為單位
  float r=length(h-e);
  if(r<4.6 && isHead>.2){
    float lid=mix(-2.9,3.2,uLid), ey=h.y-e.y;
    vec3 skin=mix(cHead,cFace,uMask*.6);
    vec3 eye=mix(cRing,skin,(1.-smoothstep(0.,.5,uLid))*.45);
    if(r<2.95) eye=r<mix(1.9,1.15,uPin)?cPupil:cIris;
    if(length(h-e-vec3(0.,1.15,.95))<1.05) eye=vec3(1.);
    if(ey>lid && r<2.95) eye=mix(skin,vec3(1.),.18);
    if(r<2.95 && uLid<.25 && abs(ey+1.-.05*(h.z-e.z)*(h.z-e.z))<.55) eye=vec3(.17,.09,.08); // 閉眼的弧線
    c=mix(eye,c,smoothstep(4.1,4.5,r));
  }
  return c;
}

void main(){
  float u=uv.x*uHalf, v=uv.y*uHalf+uCenterV, ce=cos(uElev), se=sin(uElev);
  { vec2 q=vec2(u,v)-uPivot; float c=cos(uSwing), s=sin(uSwing); u=uPivot.x+c*q.x+s*q.y; v=uPivot.y-s*q.x+c*q.y; } // 搬運時繞著抓握處傾斜
  vec3 back=vec3(0.,se,ce);
  vec3 ro=(vec3(u,0.,0.)+vec3(0.,ce,-se)*v+back*90.)*uYaw, rd=-back*uYaw;
  vec3 toCam=-rd;
  ro.y-=uLift;

  float t=10., near=1e3, nearT=0.; bool hit=false;
  for(int i=0;i<80;i++){
    float d=map(ro+rd*t);
    if(d<near){ near=d; nearT=t; }
    if(d<.04){ hit=true; break; }
    t+=d*.8;
    if(t>175.) break;
  }

  vec4 col=vec4(0.);
  if(hit){
    vec3 p=ro+rd*t, n=normalAt(p), base=paint(p);
    vec3 L=normalize(vec3(-.45,.8,.55))*uYaw;
    float lam=dot(n,L), facing=dot(n,toCam);
    vec3 shade=base*mix(vec3(.80,.60,.58),vec3(.70,.70,.86),smoothstep(.1,.5,base.b));
    vec3 c=mix(shade,base,smoothstep(-.08,.14,lam));
    c=mix(c,min(base*1.12+.07,1.),smoothstep(.80,.90,lam)*.65);
    c=mix(c,base*.42,smoothstep(.34,.10,facing)*.6); // 部位互相遮擋時的輪廓
    col=vec4(c,1.);
  } else {
    float edge=1.-smoothstep(uOutline-uPx*.7,uOutline+uPx*.7,near);
    if(edge>0.) col=vec4(mix(vec3(.13,.07,.08),paint(ro+rd*nearT)*.3,.45),1.)*edge;
  }
  if(col.a<1.){ // 地面陰影
    vec3 g=ro+rd*((ro.y+uLift)/-rd.y);
    float s=length((g.xz-vec2(uBodyO.x,uBodyO.z-3.))/vec2(uBody.x+2.,uBody.z+4.));
    col+=vec4(0.,0.,0.,uShadow*smoothstep(1.05,.55-uLift*.012,s)/(1.+uLift*.035))*(1.-col.a);
  }
  outColor=col;
}`;

const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255);

Parrot.Renderer = class {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false }));
    if (!gl) throw new Error('此環境不支援 WebGL2');
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(program, sh);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const cache = {};
    this.loc = (n) => (n in cache ? cache[n] : (cache[n] = gl.getUniformLocation(program, n)));
  }

  // cssSize：畫布在螢幕上的邊長；ratio：每個 CSS 像素畫幾個實際像素（含超取樣）
  resize(cssSize, ratio) {
    const px = Math.round(cssSize * ratio);
    if (this.canvas.width !== px) this.canvas.width = this.canvas.height = px;
    this.canvas.style.width = this.canvas.style.height = cssSize + 'px';
  }

  draw(rig, sp, { outline = 1.5, shadow = 0.24 } = {}) {
    const { gl, loc } = this;
    const f = (n, v) => gl.uniform1f(loc(n), v);
    const v3 = (n, v) => gl.uniform3fv(loc(n), v);
    const m3 = (n, v) => gl.uniformMatrix3fv(loc(n), false, v);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    f('uHalf', Parrot.BOX / 2);
    f('uCenterV', Parrot.CENTER_V);
    f('uElev', Parrot.ELEV);
    f('uPx', Parrot.BOX / this.canvas.width);
    f('uOutline', outline);
    f('uShadow', shadow * rig.ground);
    f('uLift', rig.lift); f('uSwing', rig.swing); gl.uniform2fv(loc('uPivot'), rig.pivot);
    f('uPin', rig.pin); f('uPuff', rig.puff); f('uFan', rig.fan);
    gl.uniform1fv(loc('uSpread'), rig.spread); gl.uniform1fv(loc('uBend'), rig.bend);
    m3('uYaw', rotY(rig.yaw));
    v3('uBodyO', rig.bodyO); m3('uBodyR', rig.bodyR);
    v3('uNeck', rig.neck);
    v3('uHeadO', rig.headO); m3('uHeadR', rig.headR);
    v3('uTailO', rig.tailO); m3('uTailR', rig.tailR);
    v3('uWingO', rig.wingO); m3('uWingR', rig.wingR);
    v3('uHip', rig.hip); v3('uFoot', rig.foot); m3('uFootR', rig.footR);
    f('uJaw', rig.jaw); f('uLid', rig.lid);
    gl.uniform2fv(loc('uTail'), sp.tail);
    f('uVest', sp.vest); f('uHood', sp.hood); f('uMask', sp.mask); f('uCollar', sp.collar); f('uCheek', sp.cheek); f('uWing', sp.wing); f('uNeckR', sp.neck);
    f('uEye', sp.eye); f('uBeak', sp.beak); v3('uBeakO', beakAt(sp));
    v3('uBody', sp.body); v3('uChest', sp.chest); v3('uHead', sp.head);
    for (const k in sp.color) v3('c' + k[0].toUpperCase() + k.slice(1), hex(sp.color[k]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
};
