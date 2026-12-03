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
