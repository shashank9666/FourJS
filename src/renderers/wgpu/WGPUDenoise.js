export const SSGI_DENOISE_WGSL = /* wgsl */`
struct U { params:vec4<f32> };
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var gN: texture_2d<f32>;
@group(0) @binding(3) var gD: texture_depth_2d;
@group(0) @binding(4) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{
  let dim=vec2<i32>(textureDimensions(gD)); let c=vec2<i32>(i.uv*vec2<f32>(dim));
  let N=normalize(textureLoad(gN,c,0).xyz*2.0-1.0); let d=textureLoad(gD,c,0);
  var sum=vec3<f32>(0.0); var wsum=0.0;
  for(var y=-2;y<=2;y=y+1){ for(var x=-2;x<=2;x=x+1){
    let sc=clamp(c+vec2<i32>(x,y),vec2<i32>(0),dim-1); let suv=(vec2<f32>(sc)+0.5)/vec2<f32>(dim);
    let n2=normalize(textureLoad(gN,sc,0).xyz*2.0-1.0); let d2=textureLoad(gD,sc,0);
    let wn=max(dot(N,n2),0.0); let wd=exp(-abs(d-d2)*200.0); let w=wn*wd;
    sum += textureSampleLevel(src,samp,suv,0.0).rgb*w; wsum += w;
  }}
  return vec4<f32>(sum/max(wsum,0.0001),1.0);
}`;

export default { SSGI_DENOISE_WGSL };
