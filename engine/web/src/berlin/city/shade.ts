// Materials for the city's own 3D things (Christmas trees, Wall elements, lights), written like the engine's own
// (live/models.ts): the shared uniforms U, the scene's sun, sky, shadows and fog (COMMON_FRAG lit()/fog()), and HDR
// values for whatever should glow, which the engine's bloom pyramid picks up at night.
import * as THREE from 'three';
import { COMMON_FRAG, COMMON_VERT, U } from '../../engine/env.ts';

/** Instanced, flat-shaded miniature: per-vertex `col` and `kind`, per-instance `iInfo` (x seed, y open, z selected, w spare).
 *  `emit` is GLSL that may add light to `c` (it sees alb, N, vK, vI). */
export function miniMat(emit: string, extraU: Record<string, { value: unknown }> = {}) {
  const vs = COMMON_VERT + /* glsl */ `attribute vec3 col; attribute float kind; attribute vec4 iInfo; varying vec3 vW,vN,vC; varying float vK; varying vec4 vI;
    void main(){ vec4 w=modelMatrix*instanceMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix*instanceMatrix)*normal); vC=col; vK=kind; vI=iInfo; gl_Position=projectionMatrix*viewMatrix*w; }`;
  const fs = COMMON_FRAG + Object.keys(extraU).map((k) => `uniform float ${k};`).join('') + /* glsl */ `varying vec3 vW,vN,vC; varying float vK; varying vec4 vI;
    void main(){ REFLCLIP vec3 N=normalize(vN); if(!gl_FrontFacing) N=-N; vec3 alb=vC; vec3 c=lit(alb,N,vW,mix(.75,1.,N.y*.5+.5));
      ${emit}
      c=mix(c,c*1.35+vec3(.06,.05,.03),vI.z); gl_FragColor=vec4(fog(c,vW,cameraPosition),1.); }`;
  return new THREE.ShaderMaterial({ uniforms: { ...U, ...extraU }, vertexShader: vs, fragmentShader: fs, side: THREE.DoubleSide });
}

/** The depth-only twin for the engine's shadow pass (engine.ts drawList uses userData.depth). */
export const miniDepth = () => new THREE.ShaderMaterial({ vertexShader: 'void main(){ gl_Position=projectionMatrix*viewMatrix*modelMatrix*instanceMatrix*vec4(position,1.); }', fragmentShader: 'void main(){}', colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 });

/**
 * Glowing points with a size in metres (clamped to a pixel range): fairy lights, star halos, beacon heads.
 * Attributes: position (world), lc (rgb), li (x twinkle phase 0..1, y on 0/1, z size in m, w style: 0 light, 1 halo, 2 beacon).
 */
export function lightsMat() {
  return new THREE.ShaderMaterial({
    uniforms: { ...U }, transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `uniform float uPx,uTime,uLamps; attribute vec3 lc; attribute vec4 li; varying vec3 vC; varying float vA,vS;
      void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*mv; gl_Position.z-=.0004*gl_Position.w; float px=li.z/(max(-mv.z,1.)*uPx);
        float tw=.5+.5*sin(uTime*(1.9+li.x*1.6)+li.x*40.); float n=uLamps; float a;
        if(li.w<.5){ a=li.y>.5?mix(.55+.4*tw,.25+.75*tw*tw,n)*(1.+n*5.):n*.9; gl_PointSize=clamp(px,2.4,8.); }
        else if(li.w<1.5){ a=(li.y>.5?(.75+.25*tw):.4)*(.25+n*1.6); gl_PointSize=clamp(px,6.,52.); }
        else { a=(li.y>.5?1.:.3)*(.6+n*3.); gl_PointSize=clamp(px,3.,10.); }
        vC=lc; vA=a; vS=li.w; }`,
    fragmentShader: /* glsl */ `precision highp float; varying vec3 vC; varying float vA,vS;
      void main(){ vec2 p=gl_PointCoord*2.-1.; float d=length(p); if(d>1.||vA<.005) discard;
        float k=vS>.5&&vS<1.5?pow(1.-d,2.2):smoothstep(1.,.35,d)+.6*smoothstep(.45,0.,d);
        gl_FragColor=vec4(vC*vA*k,1.); }`,
  });
}
