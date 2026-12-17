/**
 * Screen-Space Global Illumination pass (SSGI).
 * Approximates single-bounce diffuse indirect light from the HDR lighting buffer.
 */
export const SSGI_WGSL = /* wgsl */`
struct U { invVP:mat4x4<f32>, proj:mat4x4<f32>, params:vec4<f32> };
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var gN: texture_2d<f32>;
@group(0) @binding(2) var gD: texture_depth_2d;
@group(0) @binding(3) var hdr: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn worldFromDepth(uv:vec2<f32>, depth:f32)->vec3<f32>{ let ndc=vec4<f32>(uv.x*2.0-1.0,(1.0-uv.y)*2.0-1.0,depth,1.0); let wp=u.invVP*ndc; return wp.xyz/wp.w; }
fn hash(p:vec3<f32>)->f32{ return fract(sin(dot(p,vec3<f32>(127.1,311.7,74.7)))*43758.5453); }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{
  let dim=vec2<i32>(textureDimensions(gD)); let c=vec2<i32>(i.uv*vec2<f32>(dim));
  let depth=textureLoad(gD,c,0); if(depth>=1.0){ return vec4<f32>(0.0); }
  let N=normalize(textureLoad(gN,c,0).xyz*2.0-1.0);
  let world=worldFromDepth(i.uv,depth);
  let radius=u.params.x; let strength=u.params.y; let t=u.params.z;
  var gi=vec3<f32>(0.0);
  for(var k=0;k<12;k=k+1){
    let fi=f32(k);
    let h1=hash(vec3<f32>(f32(c.x),f32(c.y),fi+t));
    let h2=hash(vec3<f32>(fi+t,f32(c.x),f32(c.y)));
    let h3=hash(vec3<f32>(f32(c.y),fi+t,f32(c.x)));
    let dir=normalize(N + normalize(vec3<f32>(h1*2.0-1.0,h2*2.0-1.0,h3*2.0-1.0))*0.9);
    let d = radius*(0.2 + 0.8*h1);
    let sp=u.proj*vec4<f32>(world+dir*d,1.0); let sn=sp.xyz/sp.w; let suv=vec2<f32>(sn.x*0.5+0.5,0.5-sn.y*0.5);
    if(suv.x<0.0||suv.x>1.0||suv.y<0.0||suv.y>1.0){ continue; }
    let sc=vec2<i32>(suv*vec2<f32>(dim)); let sd=textureLoad(gD,sc,0);
    let sWorld=worldFromDepth(suv,sd); let v=sWorld-world; let dist=length(v);
    if(dist<radius && dist>0.02){
      let ndotl=max(dot(N,normalize(v)),0.0);
      gi += textureLoad(hdr,sc,0).rgb * ndotl / (1.0 + dist*2.0);
    }
  }
  return vec4<f32>(gi/12.0 * strength, 1.0);
}`;

export const SSGI_TEMPORAL_WGSL = /* wgsl */`
struct U { invVP:mat4x4<f32>, prevVP:mat4x4<f32>, params:vec4<f32> };
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var cur: texture_2d<f32>;
@group(0) @binding(2) var hist: texture_2d<f32>;
@group(0) @binding(3) var depth: texture_depth_2d;
@group(0) @binding(4) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn worldFromDepth(uv:vec2<f32>, d:f32)->vec3<f32>{ let ndc=vec4<f32>(uv.x*2.0-1.0,(1.0-uv.y)*2.0-1.0,d,1.0); let wp=u.invVP*ndc; return wp.xyz/wp.w; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{
  let dim=vec2<i32>(textureDimensions(depth)); let c=vec2<i32>(i.uv*vec2<f32>(dim));
  let d=textureLoad(depth,c,0); let curCol=textureLoad(cur,c,0).rgb;
  if(d>=1.0){ return vec4<f32>(curCol,1.0); }
  let world=worldFromDepth(i.uv,d);
  let prev=u.prevVP*vec4<f32>(world,1.0); let pn=prev.xyz/prev.w; let prevUv=vec2<f32>(pn.x*0.5+0.5,0.5-pn.y*0.5);
  var histCol=textureSampleLevel(hist,prevUv,0.0).rgb;
  var mn=curCol; var mx=curCol;
  for(var y=-1;y<=1;y=y+1){ for(var x=-1;x<=1;x=x+1){ let s=textureLoad(cur,clamp(c+vec2<i32>(x,y),vec2<i32>(0),dim-1),0).rgb; mn=min(mn,s); mx=max(mx,s);} }
  histCol=clamp(histCol,mn,mx);
  let valid = prevUv.x>=0.0 && prevUv.x<=1.0 && prevUv.y>=0.0 && prevUv.y<=1.0;
  let prevD = textureSampleLevel(depth,samp,prevUv,0.0);
  let disocclusion = abs(prevD-d) > 0.01;
  let blend = select(0.1, 1.0, !valid || disocclusion);
  return vec4<f32>(mix(histCol,curCol,blend),1.0);
}`;

export default class WGPUSSGIPass {

	constructor( backend ) {

		this.backend = backend;
		this.enabled = true;
		this.strength = 0.8;
		this.radius = 2.0;
		this.temporal = true;

	}

}
