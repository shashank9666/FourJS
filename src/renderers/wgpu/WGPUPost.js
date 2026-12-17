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

export const AUTO_EXPOSURE_HISTOGRAM_WGSL = /* wgsl */`
struct HistParams { params: vec4<f32> };
@group(0) @binding(0) var<uniform> u: HistParams;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> histogram: array<atomic<u32>, 256>;

var<workgroup> localHist: array<atomic<u32>, 256>;

@compute @workgroup_size(16, 16)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32
) {
  atomicStore(&localHist[lidx], 0u);
  workgroupBarrier();

  let dim = textureDimensions(hdr);
  if (gid.x < dim.x && gid.y < dim.y) {
    let col = textureLoad(hdr, vec2<i32>(gid.xy), 0).rgb;
    let lum = dot(col, vec3<f32>(0.2126, 0.7152, 0.0722));
    let minLog = u.params.x;
    let invRange = u.params.y;
    let logLum = clamp((log2(max(lum, 1e-5)) - minLog) * invRange, 0.0, 1.0);
    let bin = min(255u, u32(logLum * 255.0));

    let uv = (vec2<f32>(gid.xy) + 0.5) / vec2<f32>(dim);
    let d = uv - vec2<f32>(0.5, 0.5);
    let w = mix(1.0, exp(-dot(d, d) * 6.0), u.params.z);
    let iw = max(1u, u32(round(w * 16.0)));
    atomicAdd(&localHist[bin], iw);
  }
  workgroupBarrier();

  let c = atomicLoad(&localHist[lidx]);
  if (c > 0u) {
    atomicAdd(&histogram[lidx], c);
  }
}
`;

export const AUTO_EXPOSURE_ADAPT_WGSL = /* wgsl */`
struct AdaptParams {
  params: vec4<f32>,
  params2: vec4<f32>,
  params3: vec4<f32>
};
@group(0) @binding(0) var<uniform> u: AdaptParams;
@group(0) @binding(1) var<storage, read_write> histogram: array<u32, 256>;
@group(0) @binding(2) var<storage, read_write> exposureBuf: array<f32, 4>;

var<workgroup> counts: array<u32, 256>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) lidx: u32) {
  let c = histogram[lidx];
  counts[lidx] = c;
  histogram[lidx] = 0u;
  workgroupBarrier();

  if (lidx == 0u) {
    var total: u32 = 0u;
    for (var i = 0u; i < 256u; i = i + 1u) {
      total = total + counts[i];
    }

    let minLog = u.params.x;
    let logRange = u.params.y;
    let dt = u.params.z;
    let comp = u.params.w;

    let minExp = u.params2.x;
    let maxExp = u.params2.y;
    let speedUp = u.params2.z;
    let speedDown = u.params2.w;

    let lowPct = u.params3.x;
    let highPct = u.params3.y;
    let resetFlag = u.params3.z;
    let middleGrey = u.params3.w;

    var avgLogLum = 0.0;
    if (total > 0u) {
      let lowCount = f32(total) * lowPct;
      let highCount = f32(total) * highPct;
      var running = 0.0;
      var wSum = 0.0;
      var valSum = 0.0;
      for (var i = 0u; i < 256u; i = i + 1u) {
        let cnt = f32(counts[i]);
        let nextRun = running + cnt;
        let lo = max(running, lowCount);
        let hi = min(nextRun, highCount);
        if (hi > lo) {
          let used = hi - lo;
          let binLog = minLog + (f32(i) / 255.0) * logRange;
          valSum = valSum + binLog * used;
          wSum = wSum + used;
        }
        running = nextRun;
      }
      avgLogLum = select(0.0, valSum / wSum, wSum > 0.0);
    }

    let avgLum = exp2(avgLogLum);
    let targetExp = clamp((middleGrey / max(avgLum, 1e-4)) * exp2(comp), minExp, maxExp);
    let prevExp = exposureBuf[0];
    var adapted = targetExp;
    if (resetFlag < 0.5 && prevExp > 0.0) {
      let speed = select(speedDown, speedUp, targetExp > prevExp);
      let alpha = 1.0 - exp(-max(dt, 0.0) * speed);
      adapted = prevExp + (targetExp - prevExp) * alpha;
    }

    exposureBuf[0] = adapted;
    exposureBuf[1] = targetExp;
    exposureBuf[2] = avgLogLum;
    exposureBuf[3] = log2(max(1.0 / (1.2 * max(adapted, 1e-5)), 1e-5));
  }
}
`;

export const LOCAL_EXPOSURE_LUMA_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var aux: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> exposureBuf: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<f32>(textureDimensions(hdr));
  let stepUv = (u.params.x / max(dim, vec2<f32>(1.0)));
  let centerCol = textureSampleLevel(hdr, samp, i.uv, 0.0).rgb;
  let centerLog = log2(max(dot(centerCol, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4));

  var sumLog = 0.0;
  var sumW = 0.0;
  for (var y = -2; y <= 2; y = y + 1) {
    for (var x = -2; x <= 2; x = x + 1) {
      let off = vec2<f32>(f32(x), f32(y)) * stepUv;
      let c = textureSampleLevel(hdr, samp, clamp(i.uv + off, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0).rgb;
      let l = log2(max(dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4));
      let spatialW = exp(-f32(x * x + y * y) * 0.2);
      let rangeW = exp(-pow(l - centerLog, 2.0) * 0.5);
      let w = spatialW * rangeW;
      sumLog = sumLog + l * w;
      sumW = sumW + w;
    }
  }
  let baseLog = sumLog / max(sumW, 1e-5);
  return vec4<f32>(baseLog, centerLog, 0.0, 1.0);
}
`;

export const LOCAL_EXPOSURE_APPLY_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var localLuma: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> exposureBuf: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let col = textureSampleLevel(hdr, samp, i.uv, 0.0).rgb;
  let enabled = u.params.x;
  if (enabled < 0.5) {
    return vec4<f32>(col, 1.0);
  }
  let hiScale = u.params.y;
  let shScale = u.params.z;
  let detailStr = u.params.w;
  let middleGrey = u.params2.x;
  let useAuto = u.params2.y;
  let manualExp = u.params2.z;
  let expVal = select(manualExp, max(exposureBuf[0], 1e-4), useAuto > 0.5);

  let lum = max(dot(col, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4);
  let curLog = log2(lum);
  let baseLog = textureSampleLevel(localLuma, samp, i.uv, 0.0).r;
  let detailLog = curLog - baseLog;
  let midLog = log2(max(middleGrey / expVal, 1e-4));
  let diff = baseLog - midLog;
  let scale = select(shScale, hiScale, diff > 0.0);
  let targetLog = midLog + diff * scale + detailLog * detailStr;
  let gain = exp2(targetLog - curLog);
  return vec4<f32>(col * gain, 1.0);
}
`;

export const PHYSICAL_DOF_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var aux: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> exposureBuf: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn linearDepth(d: f32, near: f32, far: f32) -> f32 {
  return (near * far) / max(far - d * (far - near), 1e-4);
}

fn computeCoC(d: f32) -> f32 {
  let focal = u.params.x;
  let aperture = u.params.y;
  let focusDist = u.params.z;
  let sensorH = u.params.w;
  let near = u.params2.x;
  let far = u.params2.y;
  let maxRadius = u.params2.z;
  let viewH = u.params2.w;
  if (maxRadius <= 0.0) { return 0.0; }
  let z = linearDepth(d, near, far);
  let cocM = abs(z - focusDist) / max(z, 1e-4) * (aperture * focal) / max(focusDist - focal, 1e-4);
  return clamp((cocM / max(sensorH, 1e-4)) * viewH, 0.0, maxRadius);
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(hdr));
  let centerPx = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let centerCol = textureLoad(hdr, centerPx, 0).rgb;
  let centerD = textureLoad(depthTex, centerPx, 0);
  let centerCoC = computeCoC(centerD);
  if (centerCoC < 0.5) {
    return vec4<f32>(centerCol, 1.0);
  }

  let invDim = 1.0 / max(vec2<f32>(dim), vec2<f32>(1.0));
  var acc = centerCol;
  var wSum = 1.0;
  let goldenAngle = 2.39996323;
  for (var s = 1; s <= 16; s = s + 1) {
    let r = sqrt(f32(s) / 16.0) * centerCoC;
    let a = f32(s) * goldenAngle;
    let off = vec2<f32>(cos(a), sin(a)) * r * invDim;
    let suv = clamp(i.uv + off, vec2<f32>(0.0), vec2<f32>(1.0));
    let spx = clamp(vec2<i32>(suv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
    let sd = textureLoad(depthTex, spx, 0);
    let scoc = computeCoC(sd);
    let w = clamp(scoc / max(centerCoC, 1e-3), 0.15, 1.0);
    acc = acc + textureSampleLevel(hdr, samp, suv, 0.0).rgb * w;
    wSum = wSum + w;
  }
  return vec4<f32>(acc / wSum, 1.0);
}
`;

export const RENDER_OUTPUT_WGSL = /* wgsl */`
struct U { params: vec4<f32>, params2: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var hdr: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> exposureBuf: array<f32, 4>;
@group(0) @binding(5) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn tmReinhard(x: vec3<f32>) -> vec3<f32> { return x / (1.0 + x); }
fn tmCineon(x: vec3<f32>) -> vec3<f32> {
  let c = max(x - 0.004, vec3<f32>(0.0));
  return (c * (6.2 * c + 0.5)) / (c * (6.2 * c + 1.7) + 0.06);
}
fn tmACES(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}
fn tmAgX(x: vec3<f32>) -> vec3<f32> {
  let m = mat3x3<f32>(0.842479, 0.042328, 0.042376, 0.078434, 0.878469, 0.078434, 0.079224, 0.079166, 0.879143);
  var v = m * max(x, vec3<f32>(0.0));
  v = clamp((log2(max(v, vec3<f32>(1e-5))) + 10.0) / 14.5, vec3<f32>(0.0), vec3<f32>(1.0));
  // Punchy AgX sigmoid + toe to preserve deep shadows and smooth highlight rolloff
  v = v * v * (3.0 - 2.0 * v);
  v = pow(v, vec3<f32>(2.4));
  let mi = mat3x3<f32>(1.196879, -0.052897, -0.052972, -0.098021, 1.151903, -0.098043, -0.099030, -0.098961, 1.151074);
  return clamp(mi * v, vec3<f32>(0.0), vec3<f32>(1.0));
}
fn tmNeutral(x: vec3<f32>) -> vec3<f32> {
  let startComp = 0.8 - 0.04;
  let d = max(max(x.r, x.g), x.b);
  if (d < startComp) { return x; }
  let newPeak = 1.0 - (1.0 - startComp) * (1.0 - startComp) / max(d + 1.0 - 2.0 * startComp, 1e-4);
  return x * (newPeak / max(d, 1e-4));
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let manualExp = u.params.x;
  let useAuto = u.params.y;
  let bloomStr = u.params.z;
  let tmMode = u32(u.params.w + 0.5);
  let sat = u.params2.x;
  let contrast = u.params2.y;
  let vign = u.params2.z;

  let expVal = select(manualExp, max(exposureBuf[0], 1e-4), useAuto > 0.5);
  var base = textureSampleLevel(hdr, samp, i.uv, 0.0).rgb * expVal;
  base = base + textureSampleLevel(bloom, samp, i.uv, 0.0).rgb * bloomStr * expVal;

  var outc = base;
  if (tmMode == 2u) { outc = tmReinhard(base); }
  else if (tmMode == 3u) { outc = tmCineon(base); }
  else if (tmMode == 4u) { outc = tmACES(base); }
  else if (tmMode == 5u) { outc = tmAgX(base); }
  else if (tmMode == 6u) { outc = tmNeutral(base); }
  else { outc = clamp(base, vec3<f32>(0.0), vec3<f32>(1.0)); }

  let l = dot(outc, vec3<f32>(0.2126, 0.7152, 0.0722));
  outc = mix(vec3<f32>(l), outc, sat);
  outc = (outc - 0.5) * contrast + 0.5;
  let d = distance(i.uv, vec2<f32>(0.5));
  outc = outc * (1.0 - smoothstep(0.4, 0.9, d) * vign);
  outc = pow(clamp(outc, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2));
  return vec4<f32>(outc, 1.0);
}
`;

const _TONEMAP_MODES = {
	none: 0,
	linear: 1,
	reinhard: 2,
	cineon: 3,
	aces: 4,
	agx: 5,
	neutral: 6
};

/**
 * Orchestrates PhysicalCamera, PostProcessVolume blending, GPU AutoExposure,
 * Physical DOF, Local Exposure, and RenderOutput tone mapping on native wgpu.
 */
export class WGPUPostPipeline {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.width = 0;
		this.height = 0;

		this._histData = new Float32Array( 4 );
		this._adaptData = new Float32Array( 12 );
		this._lumaData = new Float32Array( 8 );
		this._localApplyData = new Float32Array( 8 );
		this._dofData = new Float32Array( 8 );
		this._outData = new Float32Array( 8 );

	}

	/**
	 * Allocates GPU pipelines, buffers, and intermediate textures for the given resolution.
	 *
	 * @param {number} width - Viewport width in pixels.
	 * @param {number} height - Viewport height in pixels.
	 * @param {string} [outputFormat='rgba8unorm'] - Final output texture format.
	 * @return {WGPUPostPipeline} This instance.
	 */
	init( width, height, outputFormat = 'rgba8unorm' ) {

		const b = this.backend;
		this.width = width;
		this.height = height;
		this.outputFormat = outputFormat;

		const BUF_COPY_SRC = 0x04;
		const BUF_COPY_DST = 0x08;
		const STORAGE = 0x80;
		const UNIFORM = 0x40;
		const TEX_RT = 0x10 | 0x04 | 0x01;

		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );
		this.histogramBuf = b.createBuffer( 256 * 4, STORAGE | BUF_COPY_DST | BUF_COPY_SRC, false );
		this.exposureBuf = b.createBuffer( 4 * 4, STORAGE | BUF_COPY_DST | BUF_COPY_SRC, false );
		b.wgpuDevice.writeBuffer( this.exposureBuf, 0, Buffer.from( new Float32Array( [ 1.0, 1.0, 0.0, 0.0 ] ).buffer ) );

		this.histParamsBuf = b.createBuffer( 16, UNIFORM | BUF_COPY_DST, false );
		this.adaptParamsBuf = b.createBuffer( 48, UNIFORM | BUF_COPY_DST, false );
		this.lumaParamsBuf = b.createBuffer( 32, UNIFORM | BUF_COPY_DST, false );
		this.localApplyParamsBuf = b.createBuffer( 32, UNIFORM | BUF_COPY_DST, false );
		this.dofParamsBuf = b.createBuffer( 32, UNIFORM | BUF_COPY_DST, false );
		this.outParamsBuf = b.createBuffer( 32, UNIFORM | BUF_COPY_DST, false );

		this.dofTex = b.createTexture( width, height, 'rgba16float', TEX_RT );
		this.dofView = this.dofTex.createView();
		this.localLumaTex = b.createTexture( Math.max( 1, width >> 1 ), Math.max( 1, height >> 1 ), 'rgba16float', TEX_RT );
		this.localLumaView = this.localLumaTex.createView();
		this.localAppliedTex = b.createTexture( width, height, 'rgba16float', TEX_RT );
		this.localAppliedView = this.localAppliedTex.createView();
		this.blackBloomTex = b.createTexture( 1, 1, 'rgba16float', 0x04 | 0x02 );
		this.blackBloomView = this.blackBloomTex.createView();
		this.dummyDepthTex = b.createTexture( 1, 1, 'depth24plus', 0x10 | 0x04 );
		this.dummyDepthView = this.dummyDepthTex.createView();

		this.histPipe = b.createAutoExposureHistogramPipeline( b.createShaderModule( AUTO_EXPOSURE_HISTOGRAM_WGSL ), 'main' );
		this.adaptPipe = b.createAutoExposureAdaptPipeline( b.createShaderModule( AUTO_EXPOSURE_ADAPT_WGSL ), 'main' );
		this.lumaPipe = b.createPostProcessPipeline( b.createShaderModule( LOCAL_EXPOSURE_LUMA_WGSL ), 'vs', 'fs', 'rgba16float' );
		this.localApplyPipe = b.createPostProcessPipeline( b.createShaderModule( LOCAL_EXPOSURE_APPLY_WGSL ), 'vs', 'fs', 'rgba16float' );
		this.dofPipe = b.createPostProcessPipeline( b.createShaderModule( PHYSICAL_DOF_WGSL ), 'vs', 'fs', 'rgba16float' );
		this.outPipe = b.createPostProcessPipeline( b.createShaderModule( RENDER_OUTPUT_WGSL ), 'vs', 'fs', outputFormat );

		this.adaptBG = b.createAutoExposureAdaptBindGroup( this.adaptPipe, this.adaptParamsBuf, this.histogramBuf, this.exposureBuf );
		this.initialized = true;
		return this;

	}

	/**
	 * Encodes the full Step 1 post-processing chain into `encoder`.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Frame inputs (`hdrView`, `depthView`, `outView`, `bloomView`, `settings`, `physicalCamera`, `dt`, `resetExposure`, `near`, `far`).
	 */
	encode( encoder, params ) {

		const b = this.backend;
		const {
			hdrView,
			depthView = this.dummyDepthView,
			outView,
			bloomView = this.blackBloomView,
			settings = {},
			physicalCamera = null,
			dt = 1 / 60,
			resetExposure = false,
			near = 0.1,
			far = 100.0
		} = params;

		const minLog = settings.histogramLogMin !== undefined ? settings.histogramLogMin : - 8.0;
		const maxLog = settings.histogramLogMax !== undefined ? settings.histogramLogMax : 4.0;
		const logRange = Math.max( 0.1, maxLog - minLog );

		const manualExposure = ( settings.physicalExposure && physicalCamera )
			? physicalCamera.getExposure()
			: ( settings.exposure !== undefined ? settings.exposure : ( physicalCamera ? physicalCamera.getExposure() : 1.0 ) );
		const useAuto = settings.autoExposureEnabled !== false ? 1.0 : 0.0;

		if ( useAuto > 0.5 ) {

			this._histData[ 0 ] = minLog;
			this._histData[ 1 ] = 1.0 / logRange;
			this._histData[ 2 ] = settings.centerWeight !== undefined ? settings.centerWeight : 0.5;
			this._histData[ 3 ] = 0.0;
			b.wgpuDevice.writeBuffer( this.histParamsBuf, 0, Buffer.from( this._histData.buffer ) );

			this._adaptData[ 0 ] = minLog;
			this._adaptData[ 1 ] = logRange;
			this._adaptData[ 2 ] = dt;
			this._adaptData[ 3 ] = settings.exposureCompensation !== undefined ? settings.exposureCompensation : ( physicalCamera ? physicalCamera.exposureCompensation : 0.0 );
			this._adaptData[ 4 ] = settings.minExposure !== undefined ? settings.minExposure : 0.125;
			this._adaptData[ 5 ] = settings.maxExposure !== undefined ? settings.maxExposure : 16.0;
			this._adaptData[ 6 ] = settings.speedUp !== undefined ? settings.speedUp : 3.0;
			this._adaptData[ 7 ] = settings.speedDown !== undefined ? settings.speedDown : 1.5;
			this._adaptData[ 8 ] = settings.lowPercent !== undefined ? settings.lowPercent : 0.1;
			this._adaptData[ 9 ] = settings.highPercent !== undefined ? settings.highPercent : 0.9;
			this._adaptData[ 10 ] = resetExposure ? 1.0 : 0.0;
			this._adaptData[ 11 ] = settings.middleGrey !== undefined ? settings.middleGrey : 0.18;
			b.wgpuDevice.writeBuffer( this.adaptParamsBuf, 0, Buffer.from( this._adaptData.buffer ) );

			const histBG = b.createAutoExposureHistogramBindGroup( this.histPipe, this.histParamsBuf, hdrView, this.histogramBuf );
			encoder.dispatchCompute( this.histPipe, histBG, Math.ceil( this.width / 16 ), Math.ceil( this.height / 16 ), 1 );
			encoder.dispatchCompute( this.adaptPipe, this.adaptBG, 1, 1, 1 );

		}

		// Physical DOF pass
		let activeHdrView = hdrView;
		if ( settings.dofEnabled || ( physicalCamera && physicalCamera.dofEnabled && settings.dofEnabled !== false ) ) {

			if ( physicalCamera ) {

				physicalCamera.getCoCParams( this.width, this.height, near, far, this._dofData );

			} else {

				const fl = ( settings.focalLength || 35.0 ) * 0.001;
				const fStop = Math.max( 0.5, settings.fStop || 4.0 );
				this._dofData[ 0 ] = fl;
				this._dofData[ 1 ] = fl / fStop;
				this._dofData[ 2 ] = Math.max( 0.05, settings.focusDistance || 5.0 );
				this._dofData[ 3 ] = 0.024;
				this._dofData[ 4 ] = near;
				this._dofData[ 5 ] = far;
				this._dofData[ 6 ] = settings.maxBokehRadius !== undefined ? settings.maxBokehRadius : 8.0;
				this._dofData[ 7 ] = this.height;

			}

			b.wgpuDevice.writeBuffer( this.dofParamsBuf, 0, Buffer.from( this._dofData.buffer ) );
			const dofBG = b.createPostProcessBindGroup( this.dofPipe, this.dofParamsBuf, activeHdrView, this.blackBloomView, depthView, this.exposureBuf, this.sampler );
			encoder.renderFullscreen( this.dofView, this.dofPipe, dofBG );
			activeHdrView = this.dofView;

		}

		// Local Exposure pass
		if ( settings.localExposureEnabled ) {

			this._lumaData[ 0 ] = 16.0;
			b.wgpuDevice.writeBuffer( this.lumaParamsBuf, 0, Buffer.from( this._lumaData.buffer ) );
			const lumaBG = b.createPostProcessBindGroup( this.lumaPipe, this.lumaParamsBuf, activeHdrView, this.blackBloomView, depthView, this.exposureBuf, this.sampler );
			encoder.renderFullscreen( this.localLumaView, this.lumaPipe, lumaBG );

			this._localApplyData[ 0 ] = 1.0;
			this._localApplyData[ 1 ] = settings.highlightContrastScale !== undefined ? settings.highlightContrastScale : 0.75;
			this._localApplyData[ 2 ] = settings.shadowContrastScale !== undefined ? settings.shadowContrastScale : 0.85;
			this._localApplyData[ 3 ] = settings.detailStrength !== undefined ? settings.detailStrength : 1.0;
			this._localApplyData[ 4 ] = settings.middleGrey !== undefined ? settings.middleGrey : 0.18;
			this._localApplyData[ 5 ] = useAuto;
			this._localApplyData[ 6 ] = manualExposure;
			this._localApplyData[ 7 ] = 0.0;
			b.wgpuDevice.writeBuffer( this.localApplyParamsBuf, 0, Buffer.from( this._localApplyData.buffer ) );
			const localBG = b.createPostProcessBindGroup( this.localApplyPipe, this.localApplyParamsBuf, activeHdrView, this.localLumaView, depthView, this.exposureBuf, this.sampler );
			encoder.renderFullscreen( this.localAppliedView, this.localApplyPipe, localBG );
			activeHdrView = this.localAppliedView;

		}

		// Final RenderOutput (ToneMapping + Color Grading + sRGB)
		const tmName = typeof settings.tonemap === 'string' ? settings.tonemap.toLowerCase() : 'aces';
		this._outData[ 0 ] = manualExposure;
		this._outData[ 1 ] = useAuto;
		this._outData[ 2 ] = settings.bloomStrength !== undefined ? settings.bloomStrength : 0.0;
		this._outData[ 3 ] = _TONEMAP_MODES[ tmName ] !== undefined ? _TONEMAP_MODES[ tmName ] : 4;
		this._outData[ 4 ] = settings.saturation !== undefined ? settings.saturation : 1.0;
		this._outData[ 5 ] = settings.contrast !== undefined ? settings.contrast : 1.0;
		this._outData[ 6 ] = settings.vignette !== undefined ? settings.vignette : 0.0;
		this._outData[ 7 ] = 0.0;
		b.wgpuDevice.writeBuffer( this.outParamsBuf, 0, Buffer.from( this._outData.buffer ) );
		const outBG = b.createPostProcessBindGroup( this.outPipe, this.outParamsBuf, activeHdrView, bloomView, depthView, this.exposureBuf, this.sampler );
		encoder.renderFullscreen( outView, this.outPipe, outBG );

	}

}

export default {
	BLOOM_THRESHOLD_WGSL,
	BLOOM_BLUR_WGSL,
	TAA_VELOCITY_WGSL,
	COMPOSITE_WGSL,
	AUTO_EXPOSURE_HISTOGRAM_WGSL,
	AUTO_EXPOSURE_ADAPT_WGSL,
	LOCAL_EXPOSURE_LUMA_WGSL,
	LOCAL_EXPOSURE_APPLY_WGSL,
	PHYSICAL_DOF_WGSL,
	RENDER_OUTPUT_WGSL,
	WGPUPostPipeline,
	physicalExposure
};
