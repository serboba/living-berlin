import * as THREE from 'three';
import { COMMON_FRAG, COMMON_VERT, U } from './env.ts';

const VERT = COMMON_VERT + /* glsl */ `
attribute vec4 pos4; attribute vec4 attr; attribute vec4 yr4; uniform float uYear; varying vec3 vW; varying vec3 vP; varying float vH; varying vec4 vA; varying vec2 vL; varying vec3 vD;
// yr4 holds the year a building was built, low byte then high; a tile without it reads as zero, which always shows
void main(){ vec4 w=modelMatrix*vec4(pos4.xyz,1.); vW=w.xyz; vD=w.xyz-cameraPosition; vP=pos4.xyz*2047.9375; vL=vP.xz; vH=pos4.w*4095.875; vA=floor(attr*255.+.5); gl_Position=projectionMatrix*viewMatrix*w;
  if(floor(yr4.x*255.+.5)+floor(yr4.y*255.+.5)*256.>uYear) gl_Position=vec4(2.,2.,2.,1.); }`;

// styles: 0 small house 1 brick 2 brownstone 3 stone (in Berlin mostly plastered Gründerzeit) 4 concrete (Plattenbau) 5 glass 6 industrial 7 civic 8 structure 9 modern
// 10 + a surface material (measured models, coloured roofs): 0 masonry 1 copper 2 gold 3 glass 4 lit glass 5 steel 6 beacon
// 7 blue lit glass 8 brick 9 concrete. These have no procedural windows; seed and tint bytes hold an RGB565 colour.
// tint 32..247 on styles 0-9: the wall colour, a 6x6x6 cube (OSM building:colour)
const FRAG = COMMON_FRAG + /* glsl */ `
varying vec3 vW; varying vec3 vP; varying float vH; varying vec4 vA; varying vec2 vL; varying vec3 vD; uniform float uMode,uMaskLo;
vec3 pick(vec3 a,vec3 b,vec3 c,vec3 d,float r){return r<.25?a:r<.5?b:r<.75?c:d;}
// Berlin's plaster: cream, ochre, grey, salmon, pale yellow, stone, sage, terracotta, white, and the unrenovated grey-brown
const vec3 PLASTER[10]=vec3[10](vec3(.72,.65,.50),vec3(.66,.50,.31),vec3(.58,.57,.54),vec3(.68,.47,.38),vec3(.74,.63,.37),vec3(.60,.55,.47),vec3(.51,.56,.47),vec3(.58,.36,.26),vec3(.77,.75,.70),vec3(.43,.40,.36));
// renovated Plattenbau: warm whites, yellows, greys, apricot, mint
const vec3 PLATTE[6]=vec3[6](vec3(.74,.72,.64),vec3(.76,.68,.50),vec3(.66,.66,.64),vec3(.73,.60,.50),vec3(.62,.67,.61),vec3(.79,.78,.75));
// 1 inside a box of half size h about the origin, antialiased over aa
float box(vec2 p,vec2 h,float aa){ vec2 d=abs(p)-h; return 1.-smoothstep(-aa,aa,max(d.x,d.y)); }
float band(float y,float a,float b,float aa){ return smoothstep(a-aa,a+aa,y)*(1.-smoothstep(b-aa,b+aa,y)); }
// Interior mapping: a box room behind every window. p is the point on the glass (x from the room's centre line, y up from its floor),
// d the view ray in facade space (x along the wall, y up, z out of it). Returns the albedo the ray meets, how deep (0 glass, 1 back wall) and how high.
vec3 room(vec2 p,vec3 d,vec2 sz,float D,float id,out float dep,out float hgt){
  d.x=abs(d.x)<1e-4?1e-4:d.x; d.y=abs(d.y)<1e-4?1e-4:d.y; d.z=min(d.z,-1e-3);
  float tx=max(((d.x>0.?.5:-.5)*sz.x-p.x)/d.x,0.), ty=max(((d.y>0.?sz.y:0.)-p.y)/d.y,0.), tz=-D/d.z; bool back=tz<=tx&&tz<=ty, flr=!back&&ty<=tx; float t=back?tz:flr?ty:tx; vec3 h=vec3(p,0.)+d*t;
  dep=clamp(-h.z/D,0.,1.); hgt=clamp(h.y/sz.y,0.,1.);
  vec3 wc=pick(vec3(.66,.60,.50),vec3(.60,.60,.57),vec3(.72,.67,.58),vec3(.50,.52,.50),fract(id*7.7)); float f=fract(id*13.1);
  if(back){ float fx=(fract(id*5.3)-.5)*sz.x*.45;
    if(abs(h.x-fx)<sz.x*.2&&h.y<.8+f*1.1) return pick(vec3(.16,.12,.09),vec3(.32,.27,.22),vec3(.13,.15,.19),vec3(.42,.31,.22),f); ${'' /* a cupboard or a sofa */}
    if(f>.45&&abs(h.x+fx*.7)<.32&&abs(h.y-1.75)<.24) return vec3(.22,.27,.33)*(.5+f); ${'' /* a picture */}
    return wc; }
  if(flr) return d.y<0.?pick(vec3(.34,.22,.13),vec3(.46,.34,.22),vec3(.30,.29,.28),vec3(.54,.42,.30),fract(id*3.1)):vec3(.80,.79,.76);
  return wc*.86;
}
void main(){
  REFLCLIP
  if(uMode>1.5&&farMasked(vL,uMaskLo)) discard;
  ${'' /* the normal from camera-relative positions: small numbers interpolate precisely, so the facade bearing (and its windows) holds still */}
  vec3 N=normalize(cross(dFdx(vD),dFdy(vD))); vec3 V=normalize(-vD); if(dot(N,V)<0.) N=-N;
  int st=int(vA.x+.5); float r=floor(vA.y+.5)/255., H=floor(vA.z+.5); int tint=st>=10?0:int(vA.w+.5); float r2=fract(r*7.31+.13), r3=fract(r*17.7+.41), r4=fract(r*31.9+.27); float px=max(length(dFdx(vP)),length(dFdy(vP)));
  ${'' /* a facade, in metres: floor height, ground floor, window axis, window width and height (fractions), sill height, reveal depth */}
  vec3 wall,roof,trim,frameC=vec3(.84,.83,.80); float fh=3.3, gf=0., ww=2.6, wf=.46, wfh=.5, sill=.9, dep=.15, glass=0., coat=0.; float orn=0., cornice=0., plinth=0.;
  bool shop=false, joints=false, brick=false, ribbon=false; int mull=1;
  if(st==0){ wall=pick(PLASTER[8],PLASTER[0],PLASTER[4],PLASTER[2],r); wall=mix(wall,pick(PLASTER[3],PLASTER[5],PLASTER[6],PLASTER[1],r2),step(.6,r3)); roof=pick(vec3(.30,.28,.27),vec3(.37,.33,.30),vec3(.34,.35,.36),vec3(.42,.34,.29),r2); fh=2.9; ww=3.1; wf=.40; wfh=.48; sill=.9; dep=.12; trim=mix(wall,vec3(.86,.85,.82),.6); }
  else if(st==1){ wall=pick(vec3(.42,.19,.13),vec3(.36,.16,.11),vec3(.64,.52,.34),vec3(.44,.26,.18),r); roof=pick(vec3(.34,.32,.31),vec3(.46,.44,.42),vec3(.28,.27,.27),vec3(.52,.50,.47),r2); fh=3.5; ww=2.5; wf=.42; wfh=.56; sill=.85; dep=.2; brick=true; trim=pick(vec3(.70,.66,.58),vec3(.62,.58,.52),vec3(.40,.20,.14),vec3(.74,.72,.68),r3);
    if(H<26.){ gf=4.; cornice=1.; orn=step(.5,r2)*.6; plinth=1.; } }
  else if(st==2){ wall=pick(vec3(.40,.25,.20),vec3(.46,.30,.23),vec3(.52,.36,.28),vec3(.42,.22,.17),r); roof=pick(vec3(.30,.29,.29),vec3(.36,.36,.38),vec3(.41,.38,.35),vec3(.27,.26,.27),r2); fh=3.4; ww=2.2; wf=.42; wfh=.56; dep=.22; trim=wall*1.25; cornice=1.; }
  else if(st==3&&H<34.){ ${'' /* Gründerzeit: tall floors, a rusticated ground floor (often shops), stucco window surrounds, a heavy cornice */}
    wall=PLASTER[int(r*9.99)]; roof=vec3(.40,.39,.37); trim=mix(wall,vec3(.86,.84,.79),.5+.2*r3); fh=3.55+.4*r4; gf=4.3; ww=2.7+.5*r2; wf=.43; wfh=.58; sill=.85; dep=.24;
    orn=r2>.3?1.:.35; cornice=1.; plinth=1.; shop=r3>.42; }
  else if(st==3){ wall=pick(vec3(.72,.67,.58),vec3(.66,.61,.53),vec3(.76,.72,.65),vec3(.60,.56,.50),r); roof=vec3(.48,.47,.45); trim=wall*1.12; fh=3.6; gf=4.5; ww=2.4; wf=.42; wfh=.55; dep=.25; cornice=1.; plinth=.6; shop=r3>.5; }
  else if(st==4&&H<64.){ ${'' /* Plattenbau: 2.8 m storeys, panel joints, plain wide windows */}
    wall=PLATTE[int(r*5.99)]; roof=vec3(.42,.41,.40); trim=wall; fh=2.8; ww=3.0; wf=.5; wfh=.5; sill=.88; dep=.1; joints=true; mull=2; frameC=vec3(.88,.88,.87); }
  else if(st==4){ wall=pick(vec3(.60,.58,.54),vec3(.66,.63,.57),vec3(.54,.53,.51),vec3(.58,.52,.46),r); roof=vec3(.50,.49,.47); trim=wall; fh=3.5; ww=2.2; wf=.62; wfh=.5; dep=.12; mull=2; frameC=vec3(.30,.31,.32); }
  else if(st==5){ wall=pick(vec3(.22,.30,.36),vec3(.28,.36,.40),vec3(.18,.24,.30),vec3(.34,.38,.40),r); roof=vec3(.42,.43,.44); trim=wall; fh=3.9; ww=1.5; wf=.95; wfh=.80; sill=.4; dep=.03; glass=1.; coat=.2; mull=0; frameC=pick(vec3(.55,.57,.60),vec3(.20,.21,.23),vec3(.70,.70,.68),vec3(.35,.37,.40),r2); }
  else if(st==6){ wall=pick(vec3(.60,.59,.56),vec3(.52,.42,.35),vec3(.66,.64,.60),vec3(.48,.50,.52),r); roof=pick(vec3(.60,.60,.59),vec3(.70,.70,.69),vec3(.50,.50,.50),vec3(.44,.43,.42),r2); trim=wall; fh=4.6; ww=5.5; wf=.4; wfh=.28; sill=2.6; dep=.1; mull=2; frameC=vec3(.30,.32,.33); }
  else if(st==7){ wall=pick(vec3(.70,.66,.58),vec3(.55,.31,.24),vec3(.64,.62,.58),vec3(.73,.70,.64),r); roof=pick(vec3(.40,.39,.38),vec3(.38,.46,.42),vec3(.45,.43,.41),vec3(.32,.33,.35),r2); trim=mix(wall,vec3(.85,.83,.78),.45); fh=4.1; gf=5.; ww=3.1; wf=.42; wfh=.56; dep=.26; orn=.7; cornice=1.; plinth=1.; }
  else if(st==8){ wall=vec3(.62,.60,.57); roof=vec3(.60,.585,.56); trim=wall; wf=0.; }
  else { wall=pick(vec3(.74,.73,.70),vec3(.64,.60,.55),vec3(.30,.30,.31),vec3(.58,.40,.31),r); roof=vec3(.52,.51,.49); trim=wall; fh=3.3; ww=2.2; wf=.55; wfh=.6; sill=.7; dep=.16; glass=.35; mull=2; frameC=pick(vec3(.18,.19,.20),vec3(.22,.22,.23),vec3(.80,.80,.79),vec3(.45,.46,.47),r2); ribbon=r3<.22; }
  if(tint==2){ wall=vec3(.13,.21,.30); fh=3.8; ww=1.5; wf=.97; wfh=.9; sill=.2; glass=1.; coat=.25; mull=0; orn=0.; cornice=0.; plinth=0.; shop=false; frameC=vec3(.35,.38,.42); }
  if(tint==9){ wall=vec3(.84,.84,.82); roof=vec3(.80,.80,.78); trim=wall; }
  if(tint>=32){ float ci=float(tint-32); wall=pow(vec3(floor(ci/36.),mod(floor(ci/6.),6.),mod(ci,6.))/5.,vec3(1.9))*.95; trim=mix(wall,vec3(.85,.84,.80),.35); }
  wall=mix(vec3(dot(wall,vec3(.333))),wall,1.12); wall*=.86+.14*r3;
  float up=N.y, spec=0.; vec3 alb; vec3 emit=vec3(0.); float ao=1., sk=1., win=0.; vec3 gcol=vec3(0.);
  float sv=sunVis(vW,N);
  float hr=uHour;
  if(up>.32){
    ${'' /* roofs: clay and concrete tiles, slate and zinc on the pitched; gravel, bitumen, membranes and some green on the flat */}
    float pitched=1.-smoothstep(.93,.985,up); vec2 rp=vP.xz; float rn=noise(rp*.07+r); float rs=fract(r2*3.7+r3*1.3);
    bool trad=st<=3&&H<34.||st==7;
    if(pitched>.5){
      vec2 dn=normalize(N.xz+vec2(1e-5)); float s=dot(rp,vec2(-dn.y,dn.x)), cy=vP.y*3.2, row=floor(cy);
      vec3 tile=trad?(rs<.45?vec3(.30,.115,.07):rs<.64?vec3(.25,.13,.09):rs<.84?vec3(.13,.13,.14):vec3(.33,.19,.13)):(rs<.5?vec3(.40,.42,.43):vec3(.22,.23,.24));
      if(st==6) tile=vec3(.46,.47,.47); if(st==8) tile=roof;
      alb=tile*(.86+.26*rn); float tcol=floor(s/.27+.5*row);
      float tf=smoothstep(.16,.05,px), cf=smoothstep(.5,.14,px);
      alb*=mix(1.,.80+.26*smoothstep(0.,.8,fract(cy)),cf); ${'' /* each course shades the one below */}
      alb*=mix(1.,(.86+.24*h21(vec2(row,tcol)+r*9.))*(1.-.22*smoothstep(.42,.5,abs(fract(s/.27+.5*row)-.5))),tf);
      alb=mix(alb,vec3(.20,.21,.15),.16*smoothstep(.6,.9,noise(rp*.05+r*3.))*float(trad)); ${'' /* moss and soot */}
      spec=rs>.64&&rs<.84&&trad?.12:0.;
    } else {
      vec3 b;
      if(trad) b=rs<.36?vec3(.29,.13,.08):rs<.66?vec3(.21,.21,.22):vec3(.42,.41,.39);
      else b=rs<.38?vec3(.46,.45,.43):rs<.58?vec3(.17,.17,.18):rs<.82?vec3(.62,.62,.60):rs<.9?vec3(.17,.21,.10):vec3(.36,.36,.37);
      if(st==6) b=rs<.5?vec3(.56,.56,.55):vec3(.40,.40,.41); if(st==8) b=roof;
      alb=b*(.9+.18*noise(rp*.21+r))*(.94+.12*rn);
      alb*=mix(1.,.86+.28*h21(floor(rp*11.)+r),smoothstep(.12,.04,px)); ${'' /* gravel */}
      if(b.g>b.r*1.15) alb=mix(alb,vec3(.33,.28,.17),.5*smoothstep(.4,.7,noise(rp*.09+r*5.))); ${'' /* sedum goes brown in patches */}
      if(st!=0&&st!=8){
        ${'' /* plant on the roof: boxes on a 5 m grid, each casting a shadow away from the sun */}
        vec2 sd=uSunDir.xz/max(uSunDir.y,.18)*1.3; float ef=smoothstep(3.,.8,px);
        vec2 c0=floor(rp/5.), q0=fract(rp/5.)*5.-2.5, c1=floor((rp+sd)/5.), q1=fract((rp+sd)/5.)*5.-2.5;
        float b0=step(.93,h21(c0+r*91.))*box(q0,vec2(1.2,.8),px*.6), b1=step(.93,h21(c1+r*91.))*box(q1,vec2(1.2,.8),px*.6);
        alb=mix(alb,vec3(.58,.58,.57),b0*ef); sk*=1.-b1*(1.-b0)*ef*.85;
      }
    }
    ao=1.;
  } else {
    ${'' /* the facade tangent comes from a quantized bearing, so windows hold still however noisy the derivative normal is */}
    
    float th=floor(atan(N.x,-N.z)*14.323944+.5)/14.323944; ${'' /* 4 degree steps: a facade a degree or two off its step only stretches its windows by a hair, and few sit near a step */} vec2 tq=vec2(cos(th),sin(th)); vec3 T=vec3(tq.x,0.,tq.y); float u=dot(vP.xz,tq); float v=vH; alb=wall;
    vec3 Vf=vec3(dot(V,T),V.y,dot(V,N)), Lf=vec3(dot(uSunDir,T),uSunDir.y,dot(uSunDir,N));
    float lz=max(Lf.z,.05), ky=max(Lf.y,0.)/lz, kx=Lf.x/lz, vz=max(Vf.z,.06), kvx=Vf.x/vz, kvy=Vf.y/vz;
    float aa=px*.7, det=smoothstep(.42,.13,px), fine=smoothstep(.06,.022,px);
    float g=gf>0.?gf:fh; bool g0=v<g;
    ${'' /* weathering: rain streaks under ledges, grime at the foot of the wall */}
    float streak=noise(vec2(u*.23+r*7.,v*.011+r))*.6+noise(vec2(u*.9+r*3.,v*.035))*.4;
    alb*=1.-.13*smoothstep(.5,.75,streak)*float(glass<.5); alb*=mix(.8,1.,smoothstep(0.,2.4,v));
    if(brick){ float by=v/.083, bx=u/.26+.5*mod(floor(by),2.); vec2 bc=vec2(floor(bx),floor(by)); float mo=max(smoothstep(.42,.5,abs(fract(bx)-.5)),smoothstep(.36,.5,abs(fract(by)-.5)));
      alb*=mix(1.,.84+.3*h21(bc+r*17.),smoothstep(.2,.06,px)); alb=mix(alb,vec3(.55,.52,.47),mo*.6*fine); }
    if(plinth>0.&&g0){ alb=mix(alb,mix(wall*.8,vec3(.48,.46,.43),.3),.55*plinth); float gl=min(fract(v/.52),1.-fract(v/.52))*.52; alb*=1.-.32*(1.-smoothstep(.018,.018+aa,gl))*det*plinth; }
    if(joints){ float pu=u/(2.*ww), jl=min(min(fract(pu),1.-fract(pu))*2.*ww,min(fract(v/fh),1.-fract(v/fh))*fh); alb*=1.-.28*(1.-smoothstep(.02,.02+aa,jl))*det; alb*=.96+.08*h21(vec2(floor(pu),floor(v/fh))+r*5.); }
    if(cornice>0.&&H>8.){
      float c0=H-1.05, c1=H-.42; float cb=band(v,c0,c1,aa); alb=mix(alb,trim*1.04,cb);
      alb*=1.-.3*fine*cb*step(fract(u/.55),.28)*step(v,c0+.25); ${'' /* consoles under the cornice */}
      sk*=1.-band(v,c0-.5*ky,c0,aa)*det; ao*=1.-.25*band(v,c0-.6,c0,aa);
      if(g<H-3.){ float b0=band(v,g-.02,g+.28,aa); alb=mix(alb,trim,b0*plinth); sk*=1.-band(v,g-.02-.16*ky,g-.02,aa)*det*plinth; }
    }
    if(wf>.01&&v>0.){
      float fH=g0?g:fh, fl=g0?0.:1.+floor((v-g)/fh), ly=g0?v:mod(v-g,fh), ftop=g0?g:g+fl*fh;
      float roomy=step(ftop,H+.4)*(cornice>0.&&H>8.?step(v,H-1.1):1.);
      float cu=floor(u/ww), wx=(fract(u/ww)-.5)*ww; vec2 cid=vec2(cu,fl); float id=h21(cid+vec2(r*311.,floor(th*20.)));
      float wb=sill, wt=min(sill+wfh*fH,fH-.22), hx=wf*ww*.5; bool sh=g0&&shop; if(sh){ wb=.4; wt=g-.8; hx=ww*.41; }
      if(glass>.5){ wb=sill; wt=fH-.1; }
      float hy=(wt-wb)*.5, wy=ly-(wb+wt)*.5;
      float ax=px/ww, ay=px/fh, lod=smoothstep(.95,.34,max(ax,ay*.8)), lodF=smoothstep(1.25,.5,ay), lodR=smoothstep(.5,.22,max(ax,ay));
      float wm=(ribbon||wf>.94?band(wy,-hy,hy,aa):box(vec2(wx,wy),vec2(hx,hy),aa))*roomy;
      float cov=(ribbon?1.:wf)*(wt-wb)/fH*.95*roomy, rowm=band(wy,-hy,hy,ay*fh*.5)*(ribbon?1.:wf)*roomy;
      ${'' /* frames, mullions and a transom; the reveal shows on the far side and shades the near side */}
      float fw=glass>.5?.05:.075; float pane=box(vec2(wx,wy),vec2(hx-fw,hy-fw),aa);
      if(mull>=1&&hx>.42) pane*=smoothstep(fw*.5,fw*.5+aa,abs(wx)); if(mull==1&&hy>.7) pane*=smoothstep(fw*.5,fw*.5+aa,abs(wy-hy*.4));
      if(glass>.5||ribbon) pane=band(wy,-hy+fw,hy-fw,aa)*smoothstep(fw*.5,fw*.5+aa,ww*.5-abs(wx));
      float revV=max(1.-smoothstep(-aa,aa,sign(kvx)*wx+hx-dep*abs(kvx)),1.-smoothstep(-aa,aa,sign(kvy)*wy+hy-dep*abs(kvy)))*det;
      float revS=Lf.z>0.?max(1.-smoothstep(-aa,aa,hy-dep*ky-wy),1.-smoothstep(-aa,aa,hx-dep*abs(kx)-sign(kx)*wx)):1.;
      float frm=wm*(1.-pane)*det;
      alb=mix(alb,frameC,frm*lod); alb=mix(alb,mix(wall,trim,.5)*.82,wm*revV*lod*(1.-frm)); sk*=1.-wm*revS*det*lod;
      ${'' /* stucco: surrounds, sills, hoods and on the first floor a pediment */}
      if(!sh){
        float sur=box(vec2(wx,wy),vec2(hx+.16,hy+.16),aa)*(1.-wm)*orn*roomy, sl=box(vec2(wx,wy+hy+.075),vec2(hx+.13,.07),aa)*roomy*float(glass<.5);
        float hd=0., hdS=0.; if(orn>.5&&!g0&&roomy>.5){ float yy=wy-hy-.2; hd=box(vec2(wx,yy-.1),vec2(hx+.24,.1),aa); if(fl==1.&&r4>.4){ float tr=.5*(1.-abs(wx)/(hx+.3)); hd=max(hd,band(yy,0.,tr,aa)*step(abs(wx),hx+.3)); }
          hdS=box(vec2(wx,yy+.075*ky),vec2(hx+.24,.075*ky),aa); }
        alb=mix(alb,trim,max(max(sur*.85,sl),hd)*det*lod);
        sk*=1.-max(box(vec2(wx,wy+hy+.145+.05*ky),vec2(hx+.13,.05*ky),aa)*roomy*float(glass<.5),hdS)*det*lod;
        if(orn>.5&&r3>.55&&!g0) alb=mix(alb,trim,band(ly,wb-.34,wb-.2,aa)*det*.8); ${'' /* a sill band runs along the floor */}
      }
      win=mix(mix(cov,rowm,lodF),wm*(1.-frm)*(1.-revV*lod),lod);
      if(win>.002){
        ${'' /* who is awake: homes peak in the evening, offices in the day with a sparse late floor */}
        float home=smoothstep(16.,19.5,hr)*(1.-smoothstep(21.8,25.,hr))+(1.-smoothstep(0.,1.2,hr))*.28+smoothstep(5.2,7.,hr)*(1.-smoothstep(7.5,9.5,hr))*.6, off=smoothstep(6.,8.5,hr)*(1.-smoothstep(17.5,21.5,hr))+.11;
        bool office=H>42.||st==5||st==4&&!joints||st==7||st==6; float occ=office?off*.56+.06:home*.42+.03; if(st==6) occ*=.35; if(st==3) occ*=.8;
        occ*=mix(.12,1.15,smoothstep(.12,.55,fract(r*29.3))); ${'' /* some buildings are simply dark tonight */}
        float fr0=h21(vec2(fl,r*97.)); float oc=office?occ*(.25+1.15*step(.45,fr0)*fr0)*(.45+.75*r3):occ*(.5+r3); float on=step(id,oc); float flick=h21(cid+r*13.);
        vec3 lc=office?mix(vec3(1.,.83,.60),vec3(.80,.89,1.),step(.62,h21(vec2(fl*.37,r*71.)))*.85):mix(vec3(1.,.58,.26),vec3(1.,.77,.50),flick); if(flick>.965&&!office) lc=vec3(.45,.6,1.);
        float blk=h21(floor(vec2(u/11.,v/(fh*3.)))+r*53.); float Lf2=office?step(h21(vec2(fl,r*191.)),oc*1.15)*(.3+.6*blk):oc*(.3+1.2*blk*blk);
        float Lw=mix(mix(oc*(.25+1.3*blk*blk),Lf2,lodF),on*(.35+1.1*flick*flick),lod)*uLamps*(tint==2?.4:1.);
        if(sh){ lc=vec3(1.,.80,.56); Lw=uLamps*(h21(vec2(cu,r*31.))>.4?1.1:.12)+.0; }
        float offDay=(office||sh)?smoothstep(6.5,8.5,hr)*(1.-smoothstep(17.,20.,hr))*(1.-uLamps)*(sh?.5:.3)*step(.35,id):0.;
        vec3 dayL=uSkyCol*.30+uSunCol*max(uSunDir.y,0.)*.05+vec3(1.,.96,.9)*offDay;
        vec3 inFar=vec3(.44,.40,.35)*(dayL*.55)+lc*Lw*1.15;
        vec3 inside=inFar;
        if(lodR>.01){
          float dpt,hg; vec3 ra=room(vec2(wx,ly),-Vf,vec2(ww,fH),3.4+2.6*fract(id*3.3),id,dpt,hg);
          vec3 inD=ra*(dayL*(1.-.62*dpt)+lc*Lw*(.6+.5*hg)*(1.-.35*dpt)*1.3);
          ${'' /* blinds and curtains hang at the glass */}
          float bl=step(fract(id*17.3),glass>.5?.12:.3), bf=.12+.75*fract(id*23.1), bm=bl*step(hy-2.*hy*bf,wy), cm=step(fract(id*5.1),.4)*step(hx*.68,abs(wx));
          vec3 ba=pick(vec3(.74,.72,.66),vec3(.62,.60,.55),vec3(.80,.80,.78),vec3(.55,.50,.42),fract(id*41.)), ca=pick(vec3(.62,.58,.50),vec3(.45,.30,.25),vec3(.70,.68,.62),vec3(.30,.34,.42),fract(id*29.));
          inD=mix(inD,litS(ba,N,.8,sv*(1.-revS))*.75+ba*lc*Lw*.75,bm); inD=mix(inD,ca*(dayL*.7+lc*Lw*.9),cm*(1.-bm));
          inside=mix(inFar,inD,lodR);
        }
        if(glass>.5) inside*=vec3(.55,.66,.70);
        ${'' /* the glass: every pane a little out of plane, so the sky breaks up from window to window */}
        float pj=lodR*(1.-glass*.5); vec3 Ng=normalize(N+(T*(h21(cid+3.1)-.5)+vec3(0.,h21(cid+7.7)-.5,0.))*.06*pj);
        vec3 R=reflect(-V,Ng); vec3 s=sky(vec3(R.x,max(R.y,.02),R.z)); s=mix(uGndCol*1.15+uSkyCol*.12,s,mix(.42,1.,smoothstep(-.05,.4,R.y)));
        ${'' /* the city across the street: a ragged skyline low in every reflection */}
        float az=atan(R.x,R.z); float skl=.03+.16*noise(vec2(az*.9+r*3.,.5))+.1*step(.8,noise(vec2(az*3.7,.2))); vec3 cty=mix(uGndCol*1.5,uHorizon*.55,.35)*(.75+.5*noise(vec2(az*6.,R.y*4.)))*(1.-.7*uLamps);
        s=mix(s,cty,(1.-smoothstep(skl-.015,skl+.015,R.y))*.85); s*=mix(1.,.82+.3*h21(cid+11.),pj);
        float F=coat+(1.-coat)*(.04+.96*pow(1.-max(dot(Ng,V),0.),5.)); F=min(1.,F*(1.+glass*.6));
        gcol=inside*(1.-F)+s*F+uSunCol*pow(max(dot(R,uSunDir),0.),260.)*sv*3.*(1.-uCloud)*(.5+.5*glass);
      }
    }
    ${'' /* street lamps wash the foot of the walls at night */}
    float pool=exp(-pow((fract(u/31.+r*3.)-.5)*31./8.,2.)); emit+=alb*vec3(1.,.70,.42)*uLamps*.22*exp(-max(v,0.)/4.5)*(.3+.7*pool)*(1.-win);
    if(st==2&&v<1.4) alb*=.85;
    ao*=mix(.52,1.,smoothstep(-1.,9.,v)); if(glass>.5) ao=mix(ao,1.,.3);
  }
  if(st>=10){ int m=st-10; float c16=floor(vA.y+.5)+floor(vA.w+.5)*256.; vec3 sc=vec3(floor(c16/2048.)/31.,mod(floor(c16/32.),64.)/63.,mod(c16,32.)/31.);
    alb=pow(sc,vec3(1.9))*.92; alb=mix(vec3(dot(alb,vec3(.333))),alb,.82); emit=vec3(0.); spec=0.; win=0.; sk=1.; ao=mix(.6,1.,smoothstep(-1.,12.,vH)); float ht=clamp(vH/max(H,1.),0.,1.);
    if(m==0||m==8||m==9){ alb*=.93+.12*noise(vP.xz*.11+vP.y*.07); emit+=alb*vec3(1.,.8,.58)*uLamps*(.3-.2*ht)*(up>.5?.3:1.); } ${'' /* floodlit stone */}
    else if(m==1){ alb*=.88+.2*noise(vP.xz*.35+vP.y*.25); spec=.12; emit+=alb*vec3(.85,1.,.92)*uLamps*.1; }
    else if(m==2){ spec=.75; emit+=vec3(1.,.74,.3)*uLamps*.5; }
    else if(m==3){ spec=.85; alb*=.55; }
    else if(m==4){ spec=.6; alb*=.5; emit+=vec3(1.,.86,.62)*uLamps*.9; }
    else if(m==5){ spec=.55; emit+=alb*uLamps*.1; }
    else if(m==6){ emit+=vec3(1.,.06,.03)*(.3+uLamps*1.5)*(.4+.6*smoothstep(-.2,.8,sin(uTime*1.6+r*20.))); }
    else if(m==7){ spec=.4; alb*=.65; emit+=vec3(.22,.42,1.)*uLamps*1.2; }
  }
  if(tint==1&&H>40.&&up>.12&&up<.93&&vH>H*.72){ alb=vec3(.93,.66,.17); spec=.6; win=0.; emit+=vec3(1.,.72,.28)*uLamps*.3; } ${'' /* only the curved dome is gilded */}
  if(tint==3&&vH>H*.6){ alb=vec3(.88,.87,.83); emit*=0.; spec=0.; win=0.; }
  if(tint==5&&up<=.32) alb=mix(alb,vec3(.09,.23,.16),.85);
  if(tint==6){ alb=vec3(.92,.92,.94); win=0.; emit=mix(vec3(1.,.96,.92),vec3(1.,.12,.08),smoothstep(.22,.3,abs(vH/max(H,1.)-.55)))*uLamps*1.4; }
  if(st==8){ ao=.95; win=0.; if(up>.93){ alb=mix(alb,vec3(.235,.235,.24),.72); emit+=vec3(1.,.72,.42)*uLamps*.12*(.6+.8*noise(vP.xz*.02)); } else emit+=vec3(1.,.8,.55)*uLamps*(tint==9?.09:.03); }
  if(uPlain>0.){ vec3 pc=up>.32?vec3(.80,.78,.73):vec3(.72,.70,.65); alb=mix(alb,pc,uPlain); spec*=1.-uPlain; win*=1.-uPlain; sk=mix(sk,1.,uPlain); }
  float sn=uSnow*smoothstep(.45,.8,up)*(st==8?.3:.94); alb=mix(alb,vec3(.88,.90,.94),sn); alb*=1.-.2*uWet*(1.-sn);
  vec3 c=litS(alb,N,ao,sv*sk);
  if(spec>.01){ vec3 R=reflect(-V,N); float fr=.06+.82*pow(1.-max(dot(N,V),0.),4.); vec3 s=sky(vec3(R.x,max(R.y,.02),R.z)); float skyK=mix(.55,1.,smoothstep(-.1,.4,R.y)); s=mix(uGndCol*1.2,s,skyK);
    c=mix(c,s*(.75+.25*r3),spec*fr*.6); c+=uSunCol*pow(max(dot(R,uSunDir),0.),90.)*spec*.55*(1.-uCloud)*sv; }
  c=mix(c,gcol,clamp(win,0.,1.));
  c+=emit*1.15;
  ${'' /* aviation beacons on the tallest roofs */}
  if(st<10&&H>120.&&vH>H-3.5&&up<.5) c+=vec3(1.,.05,.02)*uLamps*.22*(.35+.65*smoothstep(-.2,.8,sin(uTime*1.6+r*20.)));
  if(uXray>.01){ c=mix(c,c*.28+vec3(.012,.018,.026),uXray); }
  gl_FragColor=vec4(fog(c,vW,cameraPosition),1.);
}`;
export function buildingMaterial(far: boolean) {
  return new THREE.ShaderMaterial({ uniforms: { ...U, uMode: { value: far ? 2 : 0 }, uMaskLo: { value: 0 } }, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide });
}

/** Depth-only material used by the shadow pass for static meshes. */
export const depthMaterial = new THREE.ShaderMaterial({
  uniforms: { uYear: U.uYear }, vertexShader: 'attribute vec4 pos4; attribute vec4 yr4; uniform float uYear; void main(){ gl_Position=projectionMatrix*modelViewMatrix*vec4(pos4.xyz,1.); if(floor(yr4.x*255.+.5)+floor(yr4.y*255.+.5)*256.>uYear) gl_Position=vec4(2.,2.,2.,1.); }', fragmentShader: 'void main(){}', side: THREE.DoubleSide, colorWrite: false,
  polygonOffset: true, polygonOffsetFactor: 1.6, polygonOffsetUnits: 2,
});
