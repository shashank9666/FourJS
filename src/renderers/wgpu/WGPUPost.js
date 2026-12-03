/**
 * Post-processing stack for FourJS native wgpu: TAA resolve, bloom, tonemap, color grading.
 */
export const BLOOM_THRESHOLD_WGSL = /* wgsl */`
struct U { params:vec4<f32> }; @group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>}; @vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ let c=textureSampleLevel(src,samp,i.uv,0.0).rgb; let b=max(max(c.r,c.g),c.b); let w=max(0.0,b-u.params.x)/(b+0.001); return vec4<f32>(c*w,1.0); }
`;

export const BLOOM_BLUR_WGSL = /* wgsl */`
struct U { params:vec4<f32> }; @group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>}; @vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ let dir=vec2<f32>(u.params.z,u.params.w); var c=textureSampleLevel(src,samp,i.uv,0.0).rgb*0.227027; c+=textureSampleLevel(src,samp,i.uv+dir*1.384615,0.0).rgb*0.316216; c+=textureSampleLevel(src,samp,i.uv-dir*1.384615,0.0).rgb*0.316216; c+=textureSampleLevel(src,samp,i.uv+dir*3.230769,0.0).rgb*0.070270; c+=textureSampleLevel(src,samp,i.uv-dir*3.230769,0.0).rgb*0.070270; return vec4<f32>(c,1.0); }
`;

export const TAA_VELOCITY_WGSL = /* wgsl */`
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
  let prevD = textureSampleLevel(depth,samp,prevUv,0.0);
  let disocclusion = abs(prevD - d) > 0.01;
  let blend = select(0.08, 1.0, prevUv.x<0.0||prevUv.x>1.0||prevUv.y<0.0||prevUv.y>1.0 || disocclusion);
  return vec4<f32>(mix(histCol,curCol,blend),1.0);
}`;

export const COMPOSITE_WGSL = /* wgsl */`
struct U { params:vec4<f32>, params2:vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var ssr: texture_2d<f32>;
@group(0) @binding(3) var gA: texture_2d<f32>;
@group(0) @binding(4) var ssao: texture_2d<f32>;
@group(0) @binding(5) var bloom: texture_2d<f32>;
@group(0) @binding(6) var samp: sampler;
struct VSOut { @builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut { var p=array<vec2<f32>,3>(vec2<f32>(-1.0,-3.0),vec2<f32>(3.0,1.0),vec2<f32>(-1.0,1.0)); var o:VSOut; o.pos=vec4<f32>(p[i],0.0,1.0); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn aces(x:vec3<f32>)->vec3<f32>{ let a=2.51; let b=0.03; let c=2.43; let d=0.59; let e=0.14; return clamp((x*(a*x+b))/(x*(c*x+d)+e),vec3<f32>(0.0),vec3<f32>(1.0)); }
fn agx(x:vec3<f32>)->vec3<f32>{ let m=mat3x3<f32>(0.842,0.0423,0.0424,0.0784,0.878,0.0784,0.0792,0.0792,0.879); var v=m*x; v=clamp((log2(max(v,vec3<f32>(1e-4)))+12.47393)/16.5,vec3<f32>(0.0),vec3<f32>(1.0)); v=(v*v*(3.0-2.0*v)); let mi=mat3x3<f32>(1.196,-0.0529,-0.0529,-0.098,-1.151,-0.098,-0.099,-0.099,1.151); return clamp(mi*v,vec3<f32>(0.0),vec3<f32>(1.0)); }
fn ldt(t:texture_2d<f32>, uv:vec2<f32>, dim:vec2<i32>)->vec4<f32>{ let c=clamp(vec2<i32>(uv*vec2<f32>(dim)),vec2<i32>(0),dim-1); return textureLoad(t,c,0); }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32> {
  let dim=vec2<i32>(textureDimensions(hdr));
  let exposure=u.params.x; let vign=u.params.y; let sat=u.params2.x; let contrast=u.params2.y; let ssrOn=u.params2.w;
  var base=ldt(hdr,i.uv,dim).rgb * exposure;
  let ao = ldt(ssao,i.uv,dim).r; base *= ao;
  let refl=ldt(ssr,i.uv,dim) * ssrOn;
  let met=ldt(gA,i.uv,dim).w;
  let F0=mix(vec3<f32>(0.04), base, met);
  base = base + refl.rgb * refl.a * F0;
  base += ldt(bloom,i.uv,vec2<i32>(textureDimensions(bloom))).rgb;
  var outc=aces(base);
  let l=dot(outc,vec3<f32>(0.2126,0.7152,0.0722));
  outc=mix(vec3<f32>(l), outc, sat);
  outc=(outc-0.5)*contrast+0.5;
  let d=distance(i.uv,vec2<f32>(0.5)); outc *= 1.0 - smoothstep(0.4,0.9,d)*vign;
  outc=pow(clamp(outc,vec3<f32>(0.0),vec3<f32>(1.0)), vec3<f32>(1.0/2.2));
  return vec4<f32>(outc,1.0);
}`;

export function physicalExposure( ev100 ) { return 1.0 / ( 1.2 * Math.pow( 2, ev100 ) ); }

export default { BLOOM_THRESHOLD_WGSL, BLOOM_BLUR_WGSL, TAA_VELOCITY_WGSL, COMPOSITE_WGSL, physicalExposure };
