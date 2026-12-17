use std::sync::Arc;
use std::time::Instant;
use winit::application::ApplicationHandler;
use winit::event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::window::{Window, WindowId};
use winit::dpi::PhysicalSize;
use glam::{Mat4, Vec3};
use wgpu::util::DeviceExt;

#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct Vertex { pos:[f32;3], normal:[f32;3], uv:[f32;2], joints:[u32;4], weights:[f32;4] }

#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct SkinUniforms { mats: [[[f32;4];4]; 128] }
impl Default for SkinUniforms {
    fn default() -> Self {
        Self { mats: [Mat4::IDENTITY.to_cols_array_2d(); 128] }
    }
}

#[derive(Clone)]
struct NodeData {
    parent: Option<usize>,
    base_t: glam::Vec3,
    base_r: glam::Quat,
    base_s: glam::Vec3,
    cur_t: glam::Vec3,
    cur_r: glam::Quat,
    cur_s: glam::Vec3,
    world: Mat4,
}

struct SkinData {
    joints: Vec<usize>,
    ibms: Vec<Mat4>,
}

enum AnimProp { Translation(Vec<[f32;3]>), Rotation(Vec<[f32;4]>), Scale(Vec<[f32;3]>) }

struct AnimChannel {
    node_idx: usize,
    times: Vec<f32>,
    prop: AnimProp,
}

struct AnimSystem {
    nodes: Vec<NodeData>,
    skins: Vec<SkinData>,
    channels: Vec<AnimChannel>,
    duration: f32,
}

impl AnimSystem {
    fn empty() -> Self { Self { nodes: Vec::new(), skins: Vec::new(), channels: Vec::new(), duration: 0.0 } }
    fn evaluate(&mut self, time: f32) {
        if self.nodes.is_empty() { return; }
        for n in &mut self.nodes {
            n.cur_t = n.base_t; n.cur_r = n.base_r; n.cur_s = n.base_s;
        }
        if self.duration > 0.001 {
            let t = time % self.duration;
            for ch in &self.channels {
                if ch.times.is_empty() || ch.node_idx >= self.nodes.len() { continue; }
                let (i0, i1, alpha) = if t <= ch.times[0] {
                    (0, 0, 0.0)
                } else if t >= *ch.times.last().unwrap() {
                    let last = ch.times.len() - 1;
                    (last, last, 0.0)
                } else {
                    let mut idx = 0;
                    for k in 0..ch.times.len() - 1 {
                        if t >= ch.times[k] && t <= ch.times[k + 1] { idx = k; break; }
                    }
                    let dt = (ch.times[idx + 1] - ch.times[idx]).max(1e-6);
                    (idx, idx + 1, (t - ch.times[idx]) / dt)
                };
                let n = &mut self.nodes[ch.node_idx];
                match &ch.prop {
                    AnimProp::Translation(v) => {
                        let a = glam::Vec3::from_array(v[i0]);
                        let b = glam::Vec3::from_array(v[i1]);
                        n.cur_t = a.lerp(b, alpha);
                    }
                    AnimProp::Rotation(v) => {
                        let a = glam::Quat::from_array(v[i0]).normalize();
                        let b = glam::Quat::from_array(v[i1]).normalize();
                        n.cur_r = a.slerp(b, alpha);
                    }
                    AnimProp::Scale(v) => {
                        let a = glam::Vec3::from_array(v[i0]);
                        let b = glam::Vec3::from_array(v[i1]);
                        n.cur_s = a.lerp(b, alpha);
                    }
                }
            }
        }
        // Compute world matrices in topological order (parents before children via iterative passes)
        let mut computed = vec![false; self.nodes.len()];
        for _ in 0..16 {
            let mut any = false;
            for i in 0..self.nodes.len() {
                if computed[i] { continue; }
                let ready = match self.nodes[i].parent {
                    None => true,
                    Some(p) => computed[p],
                };
                if ready {
                    let local = Mat4::from_scale_rotation_translation(self.nodes[i].cur_s, self.nodes[i].cur_r, self.nodes[i].cur_t);
                    let parent_w = match self.nodes[i].parent {
                        None => Mat4::IDENTITY,
                        Some(p) => self.nodes[p].world,
                    };
                    self.nodes[i].world = parent_w * local;
                    computed[i] = true;
                    any = true;
                }
            }
            if !any { break; }
        }
    }
}

struct CameraShot {
    name: &'static str,
    duration: f32,
    yaw0: f32, yaw1: f32,
    pitch0: f32, pitch1: f32,
    dist0: f32, dist1: f32,
    target0: Vec3, target1: Vec3,
    fov_deg: f32,
}

struct CinematicDirector {
    enabled: bool,
    shot_idx: usize,
    shot_time: f32,
    shots: Vec<CameraShot>,
}

impl CinematicDirector {
    fn default_shots() -> Self {
        Self {
            enabled: true,
            shot_idx: 0,
            shot_time: 0.0,
            shots: vec![
                CameraShot { name: "01: Cyberpunk Skyline Push-In", duration: 6.0, yaw0: 3.14, yaw1: 2.85, pitch0: 0.22, pitch1: 0.12, dist0: 18.0, dist1: 7.5, target0: Vec3::new(0.0, 2.2, 0.0), target1: Vec3::new(0.0, 1.2, 0.0), fov_deg: 46.0 },
                CameraShot { name: "02: Low-Angle Hero Reveal", duration: 5.0, yaw0: 2.65, yaw1: 3.25, pitch0: -0.08, pitch1: 0.06, dist0: 3.6, dist1: 2.9, target0: Vec3::new(0.0, 1.0, 0.0), target1: Vec3::new(0.0, 1.25, 0.0), fov_deg: 35.0 },
                CameraShot { name: "03: Street-Level Action Track", duration: 6.0, yaw0: 1.75, yaw1: 2.45, pitch0: 0.05, pitch1: 0.10, dist0: 5.5, dist1: 4.2, target0: Vec3::new(0.0, 1.1, -2.0), target1: Vec3::new(0.0, 1.15, 0.0), fov_deg: 40.0 },
                CameraShot { name: "04: Dramatic Visor Close-Up", duration: 5.0, yaw0: 3.05, yaw1: 3.35, pitch0: 0.04, pitch1: 0.02, dist0: 2.0, dist1: 1.65, target0: Vec3::new(0.0, 1.48, 0.0), target1: Vec3::new(0.0, 1.52, 0.0), fov_deg: 30.0 },
                CameraShot { name: "05: High-Angle Drone Dive", duration: 6.0, yaw0: 3.85, yaw1: 2.90, pitch0: 0.65, pitch1: 0.25, dist0: 14.0, dist1: 5.2, target0: Vec3::new(0.0, 1.5, -4.0), target1: Vec3::new(0.0, 1.1, 0.0), fov_deg: 48.0 },
                CameraShot { name: "06: Plasma Blast Impact", duration: 6.0, yaw0: 3.35, yaw1: 2.95, pitch0: 0.08, pitch1: 0.14, dist0: 6.5, dist1: 9.5, target0: Vec3::new(0.0, 1.3, -6.0), target1: Vec3::new(0.0, 1.5, -10.0), fov_deg: 44.0 },
                CameraShot { name: "07: 360 Hero Orbit", duration: 7.0, yaw0: 0.0, yaw1: 6.28, pitch0: 0.12, pitch1: 0.18, dist0: 4.2, dist1: 3.8, target0: Vec3::new(0.0, 1.15, 0.0), target1: Vec3::new(0.0, 1.2, 0.0), fov_deg: 38.0 },
                CameraShot { name: "08: Neon Alley Silhouette", duration: 6.0, yaw0: 0.25, yaw1: -0.25, pitch0: 0.04, pitch1: 0.10, dist0: 6.0, dist1: 4.5, target0: Vec3::new(0.0, 1.2, 0.0), target1: Vec3::new(0.0, 1.3, 0.0), fov_deg: 36.0 },
                CameraShot { name: "09: Aerial Avenue Pullback", duration: 7.0, yaw0: 3.14, yaw1: 3.40, pitch0: 0.35, pitch1: 0.55, dist0: 6.0, dist1: 22.0, target0: Vec3::new(0.0, 1.2, 0.0), target1: Vec3::new(0.0, 2.5, -8.0), fov_deg: 50.0 },
                CameraShot { name: "10: Final Heroic Stance", duration: 6.0, yaw0: 2.90, yaw1: 3.14, pitch0: -0.04, pitch1: 0.05, dist0: 3.4, dist1: 2.6, target0: Vec3::new(0.0, 1.1, 0.0), target1: Vec3::new(0.0, 1.25, 0.0), fov_deg: 34.0 },
            ],
        }
    }
    fn update(&mut self, dt: f32, yaw: &mut f32, pitch: &mut f32, dist: &mut f32, target: &mut Vec3, fov_deg: &mut f32) {
        if !self.enabled || self.shots.is_empty() { return; }
        self.shot_time += dt;
        if self.shot_time >= self.shots[self.shot_idx].duration {
            self.shot_time = 0.0;
            self.shot_idx = (self.shot_idx + 1) % self.shots.len();
        }
        let s = &self.shots[self.shot_idx];
        let t = (self.shot_time / s.duration.max(0.01)).clamp(0.0, 1.0);
        // Smoothstep easing within shot
        let e = t * t * (3.0 - 2.0 * t);
        *yaw = s.yaw0 + (s.yaw1 - s.yaw0) * e;
        *pitch = s.pitch0 + (s.pitch1 - s.pitch0) * e;
        *dist = s.dist0 + (s.dist1 - s.dist0) * e;
        *target = s.target0.lerp(s.target1, e);
        *fov_deg = s.fov_deg;
    }
}

#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct GbufUniforms {
    view_proj:[[f32;4];4], prev_view_proj:[[f32;4];4], model:[[f32;4];4], prev_model:[[f32;4];4],
    normal0:[f32;4], normal1:[f32;4], normal2:[f32;4],
    mat_params:[f32;4], mat_params2:[f32;4],
}
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct LightUniforms {
    inv_view_proj:[[f32;4];4],
    shadow_vp:[[f32;4];4],
    view_proj:[[f32;4];4],
    camera_pos:[f32;4], sun_dir:[f32;4], sun_color:[f32;4], ambient:[f32;4],
    l0p:[f32;4], l0c:[f32;4], l1p:[f32;4], l1c:[f32;4], l2p:[f32;4], l2c:[f32;4],
    screen:[f32;4], // w,h,near,far
    shadow_params:[f32;4], // enabled, bias, pcf, 0
}
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct SsrUniforms { inv_vp:[[f32;4];4], vp:[[f32;4];4], cam:[f32;4], screen:[f32;4] }

struct Primitive {
    vb: wgpu::Buffer, ib: wgpu::Buffer, index_count: u32,
    model: Mat4, prev_model: Mat4, base_color:[f32;4], metallic:f32, roughness:f32, emissive:[f32;3],
    alpha_mode: u32, // 0=opaque,1=mask,2=blend
    gbuf_bg: wgpu::BindGroup, gbuf_ub: wgpu::Buffer,
    skin_ub: wgpu::Buffer, skin_idx: Option<usize>, node_idx: usize,
    shadow_bg: wgpu::BindGroup, shadow_ub: wgpu::Buffer,
    transp_bg: wgpu::BindGroup, transp_ub: wgpu::Buffer,
}

struct GBuffer {
    normal: wgpu::TextureView, // rgba16f: normal.xyz, roughness
    albedo: wgpu::TextureView, // rgba8: albedo.rgb, metallic
    emissive: wgpu::TextureView, // rgba16f: emissive.rgb, ao
    velocity: wgpu::TextureView, // rg16f: motion vector
    depth: wgpu::TextureView,   // depth24plus
}
struct HiZ { texture: wgpu::Texture, views: Vec<wgpu::TextureView>, mips: u32 }

struct Cinematic { ssr_enabled: bool, ssr_strength: f32, ssr_max_dist: f32, ssao_enabled: bool, ssao_radius: f32, ssao_strength: f32, ssgi_enabled: bool, ssgi_strength: f32, ssgi_radius: f32, bloom_enabled: bool, bloom_threshold: f32, bloom_strength: f32, shadows_enabled: bool, taa: bool, fxaa: bool, animation_enabled: bool, exposure: f32, auto_exposure: bool, ev100: f32, agx_tonemap: bool, sun_intensity: f32, ambient_intensity: f32, time_of_day: f32, vignette: f32, chromatic_aberration: f32, film_grain: f32, saturation: f32, contrast: f32 }
impl Cinematic { fn default()->Self{ Self{ ssr_enabled:false, ssr_strength:0.0, ssr_max_dist:30.0, ssao_enabled:false, ssao_radius:0.45, ssao_strength:0.0, ssgi_enabled:false, ssgi_strength:0.0, ssgi_radius:2.0, bloom_enabled:true, bloom_threshold:0.85, bloom_strength:0.45, shadows_enabled:true, taa:true, fxaa:true, animation_enabled:true, exposure:0.22, auto_exposure:true, ev100:9.5, agx_tonemap:true, sun_intensity:0.35, ambient_intensity:0.25, time_of_day:20.5, vignette:0.25, chromatic_aberration:0.0, film_grain:0.0, saturation:1.15, contrast:1.15 } }
  fn from_env()->Self {
    let mut c=Self::default();
    c.ssr_enabled=env_bool("FOURJS_SSR_ENABLED",c.ssr_enabled);
    c.ssgi_enabled=env_bool("FOURJS_SSGI_ENABLED",c.ssgi_enabled);
    c.ssao_enabled=env_bool("FOURJS_SSAO_ENABLED",c.ssao_enabled);
    c.bloom_enabled=env_bool("FOURJS_BLOOM_ENABLED",c.bloom_enabled);
    c.shadows_enabled=env_bool("FOURJS_SHADOWS_ENABLED",c.shadows_enabled);
    c.taa=env_bool("FOURJS_TAA_ENABLED",c.taa);
    c.fxaa=env_bool("FOURJS_FXAA_ENABLED",c.fxaa);
    c.animation_enabled=env_bool("FOURJS_CHARACTER_ANIMATION_ENABLED",c.animation_enabled);
    c.ambient_intensity=env_f32("FOURJS_AMBIENT_INTENSITY",c.ambient_intensity);
    c.exposure=env_f32("FOURJS_EXPOSURE",c.exposure);
    c.sun_intensity=env_f32("FOURJS_SUN_INTENSITY",c.sun_intensity);
    c.time_of_day=env_f32("FOURJS_TIME_OF_DAY",c.time_of_day);
    c.vignette=env_f32("FOURJS_VIGNETTE",c.vignette);
    c.agx_tonemap=env_bool("FOURJS_AGX_ENABLED",c.agx_tonemap);
    c.saturation=env_f32("FOURJS_SATURATION",c.saturation);
    c.contrast=env_f32("FOURJS_CONTRAST",c.contrast);
    c
  }
}
fn env_bool(key:&str, default:bool)->bool{ match std::env::var(key).ok().as_deref() { Some("1")|Some("true")|Some("TRUE")|Some("True") => true, Some("0")|Some("false")|Some("FALSE")|Some("False") => false, _ => default } }
fn env_f32(key:&str, default:f32)->f32{ std::env::var(key).ok().and_then(|v| v.parse::<f32>().ok()).unwrap_or(default) }

struct GpuState {
    window: Arc<Window>, surface: wgpu::Surface<'static>, device: wgpu::Device, queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    gbuf_pipeline: wgpu::RenderPipeline, light_pipeline: wgpu::RenderPipeline, hiz_pipeline: wgpu::ComputePipeline, depth_hiz_pipeline: wgpu::ComputePipeline,
    ssr_pipeline: wgpu::RenderPipeline, composite_pipeline: wgpu::RenderPipeline,
    shadow_pipeline: wgpu::RenderPipeline, shadow_bgl: wgpu::BindGroupLayout,
    taa_pipeline: wgpu::RenderPipeline, taa_bgl: wgpu::BindGroupLayout,
    ssao_pipeline: wgpu::RenderPipeline, ssao_bgl: wgpu::BindGroupLayout,
    ssgi_pipeline: wgpu::RenderPipeline, ssgi_bgl: wgpu::BindGroupLayout,
    ssgi_temporal_pipeline: wgpu::RenderPipeline, ssgi_temporal_bgl: wgpu::BindGroupLayout,
    ssgi_denoise_pipeline: wgpu::RenderPipeline, ssgi_denoise_bgl: wgpu::BindGroupLayout,
    add_blend_pipeline: wgpu::RenderPipeline, add_blend_bgl: wgpu::BindGroupLayout,
    transp_pipeline: wgpu::RenderPipeline, transp_bgl: wgpu::BindGroupLayout,
    bloom_threshold_pipeline: wgpu::RenderPipeline, bloom_blur_pipeline: wgpu::RenderPipeline, bloom_bgl: wgpu::BindGroupLayout, bloom_blur_bgl: wgpu::BindGroupLayout,
    fxaa_pipeline: wgpu::RenderPipeline, fxaa_bgl: wgpu::BindGroupLayout,
    blit_pipeline: wgpu::RenderPipeline, blit_bgl: wgpu::BindGroupLayout,
    gbuf_bgl: wgpu::BindGroupLayout, light_bgl: wgpu::BindGroupLayout, hiz_bgl: wgpu::BindGroupLayout, depth_hiz_bgl: wgpu::BindGroupLayout,
    ssr_bgl: wgpu::BindGroupLayout, composite_bgl: wgpu::BindGroupLayout,
    tex_sampler: wgpu::Sampler, nearest: wgpu::Sampler, shadow_sampler: wgpu::Sampler,
    gbuf: GBuffer, hiz: HiZ, hdr: wgpu::TextureView, ssr: wgpu::TextureView,
    ssao_tex: wgpu::TextureView, ssgi_tex: wgpu::TextureView, ssgi_a: wgpu::TextureView, ssgi_b: wgpu::TextureView, ssgi_denoised: wgpu::TextureView, ssgi_history: bool, bloom_a: wgpu::TextureView, bloom_b: wgpu::TextureView,
    taa_a: wgpu::TextureView, taa_b: wgpu::TextureView, taa_history: bool,
    shadow_map: wgpu::TextureView, shadow_bg: wgpu::BindGroup, shadow_ub: wgpu::Buffer,
    env_view: wgpu::TextureView, brdf_view: wgpu::TextureView,
    light_bg: wgpu::BindGroup, light_ub: wgpu::Buffer, hiz_bgs: Vec<wgpu::BindGroup>, depth_hiz_bg: wgpu::BindGroup,
    ssr_bg: wgpu::BindGroup, ssr_ub: wgpu::Buffer, composite_bg: wgpu::BindGroup, composite_ub: wgpu::Buffer,
    taa_bg_a: wgpu::BindGroup, taa_bg_b: wgpu::BindGroup, taa_ub: wgpu::Buffer,
    ssao_bg: wgpu::BindGroup, ssao_ub: wgpu::Buffer,
    ssgi_bg: wgpu::BindGroup, ssgi_ub: wgpu::Buffer,
    ssgi_temporal_bg_a: wgpu::BindGroup, ssgi_temporal_bg_b: wgpu::BindGroup, ssgi_temporal_ub: wgpu::Buffer,
    ssgi_denoise_bg: wgpu::BindGroup, ssgi_denoise_ub: wgpu::Buffer,
    bloom_threshold_bg: wgpu::BindGroup, bloom_blur_h_bg: wgpu::BindGroup, bloom_blur_v_bg: wgpu::BindGroup, bloom_ub: wgpu::Buffer,
    fxaa_bg: wgpu::BindGroup, fxaa_ub: wgpu::Buffer,
    primitives: Vec<Primitive>,
    anim_sys: AnimSystem,
    anim_start: Instant,
    last_frame: Instant,
    director: CinematicDirector,
    fov_deg: f32,
    shadow_bgs: Vec<wgpu::BindGroup>,
    cam_target: Vec3, cam_r: f32, cam_theta: f32, cam_phi: f32,
    dragging: bool, panning: bool, last_mouse: (f64,f64),
    frames: u32, fps_timer: Instant, fps: f32, frame_index: u32,
    prev_vp: Mat4,
    cfg: Cinematic,
}

fn gbuf_shader() -> &'static str { r#"
struct U { viewProj: mat4x4<f32>, prevViewProj: mat4x4<f32>, model: mat4x4<f32>, prevModel: mat4x4<f32>, n0:vec4<f32>, n1:vec4<f32>, n2:vec4<f32>, mat:vec4<f32>, mat2:vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var bcTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var nTex: texture_2d<f32>;
@group(0) @binding(4) var mrTex: texture_2d<f32>;
struct SkinU { mats: array<mat4x4<f32>, 128> };
@group(0) @binding(5) var<uniform> skin: SkinU;
struct VSIn { @location(0) pos:vec3<f32>, @location(1) normal:vec3<f32>, @location(2) uv:vec2<f32>, @location(3) joints:vec4<u32>, @location(4) weights:vec4<f32> };
struct VSOut { @builtin(position) clip:vec4<f32>, @location(0) normal:vec3<f32>, @location(1) uv:vec2<f32>, @location(2) wp:vec3<f32>, @location(3) curClip:vec4<f32>, @location(4) prevClip:vec4<f32> };
@vertex fn vs(v:VSIn)->VSOut {
  var o:VSOut;
  var lp = vec4<f32>(v.pos, 1.0);
  var ln = vec4<f32>(v.normal, 0.0);
  let wsum = v.weights.x + v.weights.y + v.weights.z + v.weights.w;
  if (wsum > 0.001) {
    let m = skin.mats[min(v.joints.x, 127u)] * v.weights.x
          + skin.mats[min(v.joints.y, 127u)] * v.weights.y
          + skin.mats[min(v.joints.z, 127u)] * v.weights.z
          + skin.mats[min(v.joints.w, 127u)] * v.weights.w;
    lp = m * lp;
    ln = m * ln;
  }
  let wp=u.model*lp; let prevWp=u.prevModel*lp;
  o.clip=u.viewProj*wp; o.curClip=o.clip; o.prevClip=u.prevViewProj*prevWp;
  let nm=mat3x3<f32>(u.n0.xyz,u.n1.xyz,u.n2.xyz);
  o.normal=normalize(nm*ln.xyz); o.uv=v.uv; o.wp=wp.xyz; return o;
}
struct GOut { @location(0) n:vec4<f32>, @location(1) a:vec4<f32>, @location(2) e:vec4<f32>, @location(3) v:vec4<f32> };
fn perturbNormal(N:vec3<f32>, wp:vec3<f32>, uv:vec2<f32>)->vec3<f32> {
  let nMap = textureSample(nTex,samp,uv).xyz*2.0-1.0;
  let dp1 = dpdx(wp); let dp2 = dpdy(wp);
  let duv1 = dpdx(uv); let duv2 = dpdy(uv);
  let dp2perp = cross(dp2,N); let dp1perp = cross(N,dp1);
  let T = dp2perp*duv1.x + dp1perp*duv2.x;
  let B = dp2perp*duv1.y + dp1perp*duv2.y;
  let invmax = inverseSqrt(max(dot(T,T),dot(B,B))+0.000001);
  return normalize(T*invmax*nMap.x + B*invmax*nMap.y + N*nMap.z);
}
@fragment fn fs(i:VSOut, @builtin(front_facing) front:bool)->GOut {
  var N=normalize(i.normal); if(!front){N=-N;}
  N = perturbNormal(N, i.wp, i.uv);
  let bc=textureSample(bcTex,samp,i.uv); let mr=textureSample(mrTex,samp,i.uv);
  if(bc.a < 0.08){ discard; }
  var albedo=bc.rgb*u.mat.rgb; var metallic=clamp(u.mat.a*mr.b,0.0,1.0); var rough=clamp(u.mat2.x*mr.g,0.04,1.0);
  // Do not treat smooth opaque furniture as glass. Only alpha/transmission can use this heuristic.
  let isGlass = bc.a < 0.85;
  if(isGlass){ rough = min(rough, 0.05); metallic = 0.0; albedo = mix(albedo, vec3<f32>(0.9,0.95,1.0), 0.35); }
  let cN=i.curClip.xy/i.curClip.w; let pN=i.prevClip.xy/max(i.prevClip.w,0.0001);
  let vel=(cN-pN)*0.5;
  var o:GOut; o.n=vec4<f32>(N*0.5+0.5, rough); o.a=vec4<f32>(albedo, metallic); o.e=vec4<f32>(u.mat2.yzw, 1.0); o.v=vec4<f32>(vel,0.0,1.0); return o;
}
"# }

fn light_shader() -> &'static str { r#"
struct U { invVP:mat4x4<f32>, shadowVP:mat4x4<f32>, viewProj:mat4x4<f32>, cam:vec4<f32>, sunDir:vec4<f32>, sunCol:vec4<f32>, amb:vec4<f32>, l0p:vec4<f32>,l0c:vec4<f32>,l1p:vec4<f32>,l1c:vec4<f32>,l2p:vec4<f32>,l2c:vec4<f32>, screen:vec4<f32>, shadowParams:vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var gN: texture_2d<f32>;
@group(0) @binding(2) var gA: texture_2d<f32>;
@group(0) @binding(3) var gE: texture_2d<f32>;
@group(0) @binding(4) var gD: texture_depth_2d;
@group(0) @binding(5) var samp: sampler;
@group(0) @binding(6) var shadowMap: texture_depth_2d;
@group(0) @binding(7) var shadowSamp: sampler_comparison;
@group(0) @binding(8) var envTex: texture_2d<f32>;
@group(0) @binding(9) var envSamp: sampler;
@group(0) @binding(10) var brdfLut: texture_2d<f32>;
struct VSOut { @builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut { var p=array<vec2<f32>,3>(vec2<f32>(-1.0,-3.0),vec2<f32>(3.0,1.0),vec2<f32>(-1.0,1.0)); var o:VSOut; o.pos=vec4<f32>(p[i],0.0,1.0); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn D_GGX(N:vec3<f32>,H:vec3<f32>,r:f32)->f32{ let a=r*r; let a2=a*a; let NdotH=max(dot(N,H),0.0); let d=NdotH*NdotH*(a2-1.0)+1.0; return a2/(3.14159265*d*d+0.0001); }
fn G_S(NdotV:f32,r:f32)->f32{ let k=(r+1.0)*(r+1.0)/8.0; return NdotV/(NdotV*(1.0-k)+k); }
fn G_Sm(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,r:f32)->f32{ return G_S(max(dot(N,V),0.0),r)*G_S(max(dot(N,L),0.0),r); }
fn F_S(c:f32,F0:vec3<f32>)->vec3<f32>{ return F0+(1.0-F0)*pow(clamp(1.0-c,0.0,1.0),5.0); }
fn envBRDFApprox(F0:vec3<f32>, roughness:f32, NdotV:f32)->vec3<f32>{
  let c0=vec4<f32>(-1.0,-0.0275,-0.572,0.022);
  let c1=vec4<f32>(1.0,0.0425,1.04,-0.04);
  let r=roughness*c0+c1;
  let a004=min(r.x*r.x,exp2(-9.28*NdotV))*r.x+r.y;
  let AB=vec2<f32>(-1.04,1.04)*a004+r.zw;
  return F0*AB.x+AB.y;
}
fn envSample(dir:vec3<f32>)->vec3<f32>{
  let d=normalize(dir); let phi=atan2(d.z,d.x); let theta=acos(clamp(d.y,-1.0,1.0));
  let uv=vec2<f32>(phi/(2.0*3.14159265)+0.5, theta/3.14159265);
  return textureSampleLevel(envTex, envSamp, uv, 0.0).rgb;
}
fn skyColor(rd:vec3<f32>, sunD:vec3<f32>)->vec3<f32>{
  let env = envSample(rd);
  let sun = pow(max(dot(rd,sunD),0.0), 180.0)*vec3<f32>(1.0,0.95,0.85)*3.0;
  return env + sun;
}
fn pbr(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,rad:vec3<f32>,alb:vec3<f32>,met:f32,rough:f32)->vec3<f32>{
  let H=normalize(V+L); let F0=mix(vec3<f32>(0.04),alb,met);
  let spec=(D_GGX(N,H,rough)*G_Sm(N,V,L,rough)*F_S(max(dot(H,V),0.0),F0))/(4.0*max(dot(N,V),0.001)*max(dot(N,L),0.001)+0.0001);
  let kD=(vec3<f32>(1.0)-F_S(max(dot(H,V),0.0),F0))*(1.0-met);
  return (kD*alb/3.14159265+spec)*rad*max(dot(N,L),0.0);
}
fn worldFromDepth(uv:vec2<f32>, depth:f32)->vec3<f32>{ let ndc=vec4<f32>(uv.x*2.0-1.0, (1.0-uv.y)*2.0-1.0, depth, 1.0); let wp=u.invVP*ndc; return wp.xyz/wp.w; }
fn projectToScreen(p:vec3<f32>)->vec3<f32>{ let c=u.viewProj*vec4<f32>(p,1.0); let n=c.xyz/max(c.w,0.0001); return vec3<f32>(n.x*0.5+0.5, 0.5-n.y*0.5, n.z); }
fn shadowFactor(world:vec3<f32>, N:vec3<f32>, L:vec3<f32>)->f32{
  if(u.shadowParams.x < 0.5){ return 1.0; }
  let wp = world + N*0.02;
  let sp=u.shadowVP*vec4<f32>(wp,1.0); let ndc=sp.xyz/sp.w;
  let uv=vec2<f32>(ndc.x*0.5+0.5, 0.5-ndc.y*0.5);
  if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0||ndc.z<0.0||ndc.z>1.0){ return 1.0; }
  let bias=max(0.0015*(1.0-dot(N,L)), 0.0003);
  var sh=0.0; let texel=1.0/2048.0;
  for(var y=-2;y<=2;y=y+1){ for(var x=-2;x<=2;x=x+1){ let o=vec2<f32>(f32(x),f32(y))*texel; sh += textureSampleCompareLevel(shadowMap, shadowSamp, uv+o, ndc.z-bias); } }
  return sh/25.0;
}
@fragment fn fs(i:VSOut)->@location(0) vec4<f32> {
  let dim=vec2<i32>(textureDimensions(gD)); let c=vec2<i32>(i.uv*vec2<f32>(dim));
  let depth=textureLoad(gD,c,0);
  let Ls=normalize(u.sunDir.xyz);
  if(depth>=1.0){
    let farW = worldFromDepth(i.uv, 1.0);
    let rd = normalize(farW - u.cam.xyz);
    return vec4<f32>(skyColor(rd, Ls), 1.0);
  }
  let nS=textureLoad(gN,c,0); let aS=textureLoad(gA,c,0); let eS=textureLoad(gE,c,0);
  let N=normalize(nS.xyz*2.0-1.0); let rough=nS.w; let albedo=aS.rgb; let met=aS.w; let emi=eS.rgb;
  let world=worldFromDepth(i.uv, depth);
  let V=normalize(u.cam.xyz-world);
  let sh=shadowFactor(world,N,Ls);
  let NdotV=max(dot(N,V),0.001);
  let F0=mix(vec3<f32>(0.04),albedo,met);
  // IBL: HDR env diffuse irradiance (few samples) + specular env with BRDF LUT approx
  var irr=envSample(N)*0.5;
  irr += envSample(normalize(N+vec3<f32>(0.8,0.4,0.0)))*0.2;
  irr += envSample(normalize(N+vec3<f32>(-0.6,0.3,0.7)))*0.15;
  irr += envSample(normalize(N+vec3<f32>(0.2,0.8,-0.5)))*0.15;
  let kS_ibl = F_S(NdotV, F0);
  let kD_ibl = (vec3<f32>(1.0)-kS_ibl)*(1.0-met);
  let diffuseIBL = kD_ibl * albedo * irr;
  let R = reflect(-V, N);
  let envCol = envSample(R);
  let brdf = textureSampleLevel(brdfLut, envSamp, vec2<f32>(NdotV, rough), 0.0).rg;
  let specIBL = (F0 * brdf.x + brdf.y) * envCol * (0.7 + 0.5*(1.0-rough));
  var color = (diffuseIBL + specIBL) * u.amb.a * 1.6;
  // direct sun
  color += pbr(N,V,Ls,u.sunCol.rgb*u.sunCol.a*sh,albedo,met,rough);
  // interior point lights with screen-space contact shadow
  let l0=u.l0p.xyz-world; let d0=length(l0); let L0=l0/max(d0,0.001);
  var sh0=1.0; { let steps=8; for(var k=1;k<=steps;k=k+1){ let t=f32(k)/f32(steps)*min(d0,1.5); let sp=u.invVP*vec4<f32>(0.0); let pp=world+L0*t; let pc=u.shadowVP*vec4<f32>(pp,1.0); let _unused=pc; let prj=projectToScreen(pp); if(prj.x>0.0&&prj.x<1.0&&prj.y>0.0&&prj.y<1.0){ let sd=textureLoad(gD,vec2<i32>(prj.xy*vec2<f32>(dim)),0); let sw=worldFromDepth(prj.xy,sd); if(distance(sw,pp)>0.02 && distance(sw,u.l0p.xyz)<d0-0.05 && distance(sw,world)<t){ sh0=0.2; break; } } } }
  color+=pbr(N,V,L0,u.l0c.rgb*u.l0c.a/(1.0+0.5*d0*d0),albedo,met,rough)*sh0;
  let l1=u.l1p.xyz-world; let d1=length(l1); let L1=l1/max(d1,0.001);
  var sh1=1.0; { let steps=8; for(var k=1;k<=steps;k=k+1){ let t=f32(k)/f32(steps)*min(d1,1.5); let pp=world+L1*t; let prj=projectToScreen(pp); if(prj.x>0.0&&prj.x<1.0&&prj.y>0.0&&prj.y<1.0){ let sd=textureLoad(gD,vec2<i32>(prj.xy*vec2<f32>(dim)),0); let sw=worldFromDepth(prj.xy,sd); if(distance(sw,pp)>0.02 && distance(sw,u.l1p.xyz)<d1-0.05 && distance(sw,world)<t){ sh1=0.2; break; } } } }
  color+=pbr(N,V,L1,u.l1c.rgb*u.l1c.a/(1.0+0.5*d1*d1),albedo,met,rough)*sh1;
  let l2=u.l2p.xyz-world; let d2=length(l2); let L2=l2/max(d2,0.001);
  var sh2=1.0; { let steps=8; for(var k=1;k<=steps;k=k+1){ let t=f32(k)/f32(steps)*min(d2,1.5); let pp=world+L2*t; let prj=projectToScreen(pp); if(prj.x>0.0&&prj.x<1.0&&prj.y>0.0&&prj.y<1.0){ let sd=textureLoad(gD,vec2<i32>(prj.xy*vec2<f32>(dim)),0); let sw=worldFromDepth(prj.xy,sd); if(distance(sw,pp)>0.02 && distance(sw,u.l2p.xyz)<d2-0.05 && distance(sw,world)<t){ sh2=0.2; break; } } } }
  color+=pbr(N,V,L2,u.l2c.rgb*u.l2c.a/(1.0+0.5*d2*d2),albedo,met,rough)*sh2;
  color+=albedo*emi;
  return vec4<f32>(color,1.0);
}
"# }

fn hiz_shader() -> &'static str { r#"
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstSize = textureDimensions(dst);
  if(gid.x>=dstSize.x || gid.y>=dstSize.y){ return; }
  let srcSize = textureDimensions(src);
  let base = vec2<i32>(gid.xy)*2;
  var d = 0.0;
  for(var y=0;y<2;y++){ for(var x=0;x<2;x++){
    let c = clamp(base+vec2<i32>(x,y), vec2<i32>(0), vec2<i32>(srcSize)-1);
    d = max(d, textureLoad(src,c,0).r);
  }}
  textureStore(dst, vec2<i32>(gid.xy), vec4<f32>(d,0.0,0.0,0.0));
}
"# }

fn ssr_shader() -> &'static str { r#"
struct U { invVP:mat4x4<f32>, vp:mat4x4<f32>, cam:vec4<f32>, screen:vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var gN: texture_2d<f32>;
@group(0) @binding(2) var gA: texture_2d<f32>;
@group(0) @binding(3) var gD: texture_depth_2d;
@group(0) @binding(4) var scene: texture_2d<f32>;
@group(0) @binding(5) var hiz: texture_2d<f32>;
@group(0) @binding(6) var samp: sampler;
struct VSOut { @builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut { var p=array<vec2<f32>,3>(vec2<f32>(-1.0,-3.0),vec2<f32>(3.0,1.0),vec2<f32>(-1.0,1.0)); var o:VSOut; o.pos=vec4<f32>(p[i],0.0,1.0); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn edgeFade(uv:vec2<f32>)->f32 { let e=min(min(uv.x,1.0-uv.x), min(uv.y,1.0-uv.y)); return smoothstep(0.0,0.12,e); }
fn worldFromDepth(uv:vec2<f32>, depth:f32)->vec3<f32>{ let ndc=vec4<f32>(uv.x*2.0-1.0,(1.0-uv.y)*2.0-1.0,depth,1.0); let wp=u.invVP*ndc; return wp.xyz/wp.w; }
fn project(p:vec3<f32>)->vec3<f32>{ let c=u.vp*vec4<f32>(p,1.0); let n=c.xyz/c.w; return vec3<f32>(n.x*0.5+0.5, 0.5-n.y*0.5, n.z); }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32> {
  let dim=vec2<i32>(textureDimensions(gD)); let c=vec2<i32>(i.uv*vec2<f32>(dim));
  let depth=textureLoad(gD,c,0);
  if(depth>=1.0){ return vec4<f32>(0.0,0.0,0.0,0.0); }
  let nS=textureLoad(gN,c,0); let aS=textureLoad(gA,c,0);
  let N=normalize(nS.xyz*2.0-1.0); let rough=nS.w; let met=aS.w;
  let gloss=1.0-rough;
  let roughFade=smoothstep(0.45,0.18,rough);
  if(gloss<0.1 || roughFade<0.001){ return vec4<f32>(0.0,0.0,0.0,0.0); }
  let world=worldFromDepth(i.uv,depth);
  let V=normalize(u.cam.xyz-world);
  let R=reflect(-V,N);
  let maxDist=u.screen.z; let steps:i32=48;
  let strength=u.screen.w;
  var t=0.15; var hitUv=vec2<f32>(0.0); var found=false;
  for(var s:i32=0;s<steps;s=s+1){
    let p=world+R*t;
    let pr=project(p);
    if(pr.x<0.0||pr.x>1.0||pr.y<0.0||pr.y>1.0||pr.z<=0.0||pr.z>=1.0){ break; }
    let sc=vec2<i32>(pr.xy*vec2<f32>(dim));
    let sd=textureLoad(gD,sc,0);
    let dz=pr.z-sd;
    let thick=0.002 + t*0.0015;
    if(dz>0.0 && dz<thick){
      hitUv=pr.xy; found=true; break;
    }
    t += maxDist/f32(steps);
  }
  let skyT = clamp(R.y*0.5+0.5, 0.0, 1.0);
  let skyCol = mix(vec3<f32>(0.62,0.66,0.72), vec3<f32>(0.28,0.48,0.82), pow(skyT,0.7));
  if(!found){
    let envFade = gloss*gloss * (0.25 + 0.75*met) * strength * 0.6 * roughFade * edgeFade(i.uv);
    return vec4<f32>(skyCol, clamp(envFade,0.0,0.5));
  }
  let hitCol=textureSampleLevel(scene,samp,hitUv,0.0).rgb;
  let edge = edgeFade(hitUv) * (1.0 - clamp(t/maxDist,0.0,1.0));
  let reflCol = mix(skyCol, hitCol, edge);
  let fade = gloss*gloss * (0.35 + 0.65*met) * strength * roughFade * edgeFade(i.uv);
  return vec4<f32>(reflCol, clamp(fade*mix(0.45,1.0,edge),0.0,0.85));
}
"# }

fn post_shader() -> &'static str { r#"
struct U { params:vec4<f32>, params2:vec4<f32>, params3:vec4<f32> };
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
fn agxDefaultContrastApprox(x:vec3<f32>)->vec3<f32>{
  let m1=mat3x3<f32>(0.842479062253094,0.0423282422610123,0.0423756549057051,0.0784335999999992,0.878468636469772,0.0784336,0.0792237451477643,0.0791661274605434,0.879142973793104);
  let m2=mat3x3<f32>(1.19687900512017,-0.0528968517574562,-0.0529716355144438,-0.0980208811401368,1.15190312990417,-0.0980434501171241,-0.0990297440797205,-0.0989611768448433,1.15107367264116);
  var v=m1*x; let min_ev=vec3<f32>(-12.47393); let max_ev=vec3<f32>(4.026069); v=clamp(log2(max(v,vec3<f32>(1e-10))),min_ev,max_ev); v=(v-min_ev)/(max_ev-min_ev);
  let c=v*v*(3.0-2.0*v);
  return clamp(m2*c,vec3<f32>(0.0),vec3<f32>(1.0));
}
fn hash(p:vec2<f32>)->f32{ return fract(sin(dot(p,vec2<f32>(127.1,311.7)))*43758.5453); }
fn ldt(t:texture_2d<f32>, uv:vec2<f32>, dim:vec2<i32>)->vec4<f32>{ let c=clamp(vec2<i32>(uv*vec2<f32>(dim)),vec2<i32>(0),dim-1); return textureLoad(t,c,0); }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32> {
  let dim=vec2<i32>(textureDimensions(hdr));
  let exposure=u.params.x; let vign=u.params.y; let chroma=u.params.z; let grain=u.params.w;
  let sat=u.params2.x; let contrast=u.params2.y; let time=u.params2.z; let ssrOn=u.params2.w;
  let agxOn = u.params3.x > 0.5;
  let uvR=i.uv+vec2<f32>(chroma,0.0); let uvB=i.uv-vec2<f32>(chroma,0.0);
  var base=vec3<f32>(ldt(hdr,uvR,dim).r, ldt(hdr,i.uv,dim).g, ldt(hdr,uvB,dim).b);
  base *= exposure;
  let ao = ldt(ssao,i.uv,dim).r;
  base *= ao;
  let refl=ldt(ssr,i.uv,dim) * ssrOn;
  let met=ldt(gA,i.uv,dim).w;
  let F0=mix(vec3<f32>(0.04), base, met);
  base = base + refl.rgb * refl.a * F0;
  let bl = ldt(bloom,i.uv,vec2<i32>(textureDimensions(bloom))).rgb;
  base += bl;
  var outc=select(aces(base), agxDefaultContrastApprox(base), agxOn);
  let l=dot(outc,vec3<f32>(0.2126,0.7152,0.0722));
  outc=mix(vec3<f32>(l), outc, sat);
  outc=(outc-0.5)*contrast+0.5;
  let dv=distance(i.uv,vec2<f32>(0.5)); outc *= 1.0 - smoothstep(0.4,0.9,dv)*vign;
  let g=(hash(i.uv*vec2<f32>(dim)+time)-0.5)*grain; outc+=g;
  outc=clamp(outc,vec3<f32>(0.0),vec3<f32>(1.0));
  return vec4<f32>(outc,1.0);
}
"# }

#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct ShadowUniforms { vp:[[f32;4];4], model:[[f32;4];4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct TaaUniforms { inv_vp:[[f32;4];4], prev_vp:[[f32;4];4], params:[f32;4], params2:[f32;4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct SsaoUniforms { inv_proj:[[f32;4];4], proj:[[f32;4];4], params:[f32;4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct SsgiUniforms { inv_vp:[[f32;4];4], proj:[[f32;4];4], params:[f32;4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct BloomUniforms { params:[f32;4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct FxaaUniforms { params:[f32;4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct PostUniforms { params:[f32;4], params2:[f32;4], params3:[f32;4] }
#[repr(C)] #[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct TransparentUniforms { view_proj:[[f32;4];4], model:[[f32;4];4], n0:[f32;4],n1:[f32;4],n2:[f32;4], mat:[f32;4], mat2:[f32;4], cam:[f32;4], sun_dir:[f32;4], sun_col:[f32;4], amb:[f32;4] }

fn shadow_shader()->&'static str { r#"struct U { vp:mat4x4<f32>, model:mat4x4<f32> }; @group(0) @binding(0) var<uniform> u:U; struct VSIn{@location(0) pos:vec3<f32>,@location(1) n:vec3<f32>,@location(2) uv:vec2<f32>}; @vertex fn vs(v:VSIn)->@builtin(position) vec4<f32>{ return u.vp*u.model*vec4<f32>(v.pos,1.0); }"# }

fn taa_shader()->&'static str { r#"struct U { invVP:mat4x4<f32>, prevVP:mat4x4<f32>, params:vec4<f32>, params2:vec4<f32> };
@group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var cur: texture_2d<f32>; @group(0) @binding(2) var hist: texture_2d<f32>; @group(0) @binding(3) var depthTex: texture_depth_2d; @group(0) @binding(4) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn worldFromDepth(uv:vec2<f32>, d:f32)->vec3<f32>{ let ndc=vec4<f32>(uv.x*2.-1.,(1.-uv.y)*2.-1.,d,1.); let w=u.invVP*ndc; return w.xyz/w.w; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{
  let dim=vec2<i32>(textureDimensions(depthTex)); let c=vec2<i32>(i.uv*vec2<f32>(dim));
  let d=textureLoad(depthTex,c,0); let curCol=textureLoad(cur,c,0).rgb;
  if(u.params.w>0.5){ return vec4<f32>(curCol,1.0); }
  let world=worldFromDepth(i.uv,d); let prevClip=u.prevVP*vec4<f32>(world,1.0); let prevNdc=prevClip.xyz/prevClip.w;
  let prevUv=vec2<f32>(prevNdc.x*0.5+0.5, 0.5-prevNdc.y*0.5);
  let onScreen=all(prevUv>=vec2<f32>(0.0))&&all(prevUv<=vec2<f32>(1.0));
  var lo=vec3<f32>(1.0); var hi=vec3<f32>(0.0);
  for(var y=-1;y<=1;y=y+1){ for(var x=-1;x<=1;x=x+1){ let sc=clamp(c+vec2<i32>(x,y),vec2<i32>(0),dim-1); let s=textureLoad(cur,sc,0).rgb; lo=min(lo,s); hi=max(hi,s); } }
  let histC=textureSampleLevel(hist,samp,prevUv,0.0).rgb; let clamped=clamp(histC,lo,hi);
  let alpha=select(u.params2.x, 1.0, !onScreen);
  return vec4<f32>(mix(clamped,curCol,alpha),1.0);
}"# }



fn ssgi_temporal_shader()->&'static str { r#"
struct U { invVP:mat4x4<f32>, prevVP:mat4x4<f32>, params:vec4<f32>, params2:vec4<f32> };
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
  var histCol=textureSampleLevel(hist,samp,prevUv,0.0).rgb;
  var mn=curCol; var mx=curCol;
  for(var y=-1;y<=1;y=y+1){ for(var x=-1;x<=1;x=x+1){ let s=textureLoad(cur,clamp(c+vec2<i32>(x,y),vec2<i32>(0),dim-1),0).rgb; mn=min(mn,s); mx=max(mx,s);} }
  histCol=clamp(histCol,mn,mx);
  let valid = prevUv.x>=0.0 && prevUv.x<=1.0 && prevUv.y>=0.0 && prevUv.y<=1.0;
  let pc = clamp(vec2<i32>(prevUv * vec2<f32>(dim)), vec2<i32>(0), dim - 1); let prevD = textureLoad(depth, pc, 0);
  let disocclusion = abs(prevD-d) > 0.01;
  let blend = select(0.12, 1.0, !valid || disocclusion);
  return vec4<f32>(mix(histCol,curCol,blend),1.0);
}
"# }
fn ssgi_shader()->&'static str { r#"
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
}"# }
fn ssao_shader()->&'static str { r#"struct U { invProj:mat4x4<f32>, proj:mat4x4<f32>, params:vec4<f32> };
@group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var gN: texture_2d<f32>; @group(0) @binding(2) var gD: texture_depth_2d; @group(0) @binding(3) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn viewPos(uv:vec2<f32>, d:f32)->vec3<f32>{ let ndc=vec4<f32>(uv.x*2.-1.,(1.-uv.y)*2.-1.,d,1.); let v=u.invProj*ndc; return v.xyz/v.w; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{
  let dim=vec2<i32>(textureDimensions(gD)); let c=vec2<i32>(i.uv*vec2<f32>(dim)); let d=textureLoad(gD,c,0); if(d>=1.0){return vec4<f32>(1.0);}
  let N=normalize(textureLoad(gN,c,0).xyz*2.-1.); let p=viewPos(i.uv,d); var occ=0.0; let radius=u.params.x;
  let taps=array<vec3<f32>,16>(vec3<f32>(0.1,0.0,0.1),vec3<f32>(-0.1,0.1,0.1),vec3<f32>(0.1,-0.1,0.2),vec3<f32>(-0.2,0.0,0.1),vec3<f32>(0.2,0.1,0.2),vec3<f32>(-0.1,-0.2,0.1),vec3<f32>(0.0,0.2,0.2),vec3<f32>(0.2,-0.2,0.3),vec3<f32>(-0.2,0.2,0.2),vec3<f32>(0.3,0.0,0.2),vec3<f32>(-0.3,-0.1,0.3),vec3<f32>(0.1,0.3,0.2),vec3<f32>(-0.1,0.3,0.3),vec3<f32>(0.3,-0.1,0.4),vec3<f32>(-0.2,-0.3,0.2),vec3<f32>(0.0,-0.3,0.3));
  for(var k=0;k<16;k=k+1){ let s=p+N*0.02+taps[k]*radius; let sp=u.proj*vec4<f32>(s,1.); let sn=sp.xyz/sp.w; let suv=vec2<f32>(sn.x*0.5+0.5,0.5-sn.y*0.5); if(suv.x<0.||suv.x>1.||suv.y<0.||suv.y>1.){continue;} let sc2=vec2<i32>(suv*vec2<f32>(dim)); let sd=textureLoad(gD,sc2,0); let sp2=viewPos(suv,sd); let range=smoothstep(0.0,1.0,radius/abs(p.z-sp2.z+0.001)); if(sp2.z>=s.z+0.02){ occ+=range; } }
  let ao=1.0-(occ/16.0)*u.params.y; return vec4<f32>(clamp(ao,0.0,1.0),0.0,0.0,1.0);
}"# }

fn physical_exposure(ev100:f32)->f32{ 1.0/(1.2*(2.0f32.powf(ev100))) }
fn bloom_threshold_shader()->&'static str { r#"struct U { params:vec4<f32> }; @group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>}; @vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ let c=textureSampleLevel(src,samp,i.uv,0.0).rgb; let b=max(max(c.r,c.g),c.b); let w=max(0.0,b-u.params.x)/(b+0.001); return vec4<f32>(c*w,1.0); }"# }

fn bloom_blur_shader()->&'static str { r#"struct U { params:vec4<f32> }; @group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>}; @vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ let dir=vec2<f32>(u.params.z,u.params.w); var c=textureSampleLevel(src,samp,i.uv,0.0).rgb*0.227027; c+=textureSampleLevel(src,samp,i.uv+dir*1.384615,0.0).rgb*0.316216; c+=textureSampleLevel(src,samp,i.uv-dir*1.384615,0.0).rgb*0.316216; c+=textureSampleLevel(src,samp,i.uv+dir*3.230769,0.0).rgb*0.070270; c+=textureSampleLevel(src,samp,i.uv-dir*3.230769,0.0).rgb*0.070270; return vec4<f32>(c,1.0); }"# }

fn fxaa_shader()->&'static str { r#"struct U { params:vec4<f32> }; @group(0) @binding(0) var<uniform> u:U; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>}; @vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
fn lum(c:vec3<f32>)->f32{return dot(c,vec3<f32>(0.299,0.587,0.114));}
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ let rcp=1.0/vec2<f32>(u.params.x,u.params.y); let rgbM=textureSampleLevel(src,samp,i.uv,0.0).rgb; let lM=lum(rgbM); let lN=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(0.,-rcp.y),0.0).rgb); let lS=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(0.,rcp.y),0.0).rgb); let lE=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(rcp.x,0.),0.0).rgb); let lW=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(-rcp.x,0.),0.0).rgb); let lMin=min(lM,min(min(lN,lS),min(lE,lW))); let lMax=max(lM,max(max(lN,lS),max(lE,lW))); let range=lMax-lMin; if(range<max(0.0312,lMax*0.125)){ return vec4<f32>(rgbM,1.0);} let lNW=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(-rcp.x,-rcp.y),0.0).rgb); let lNE=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(rcp.x,-rcp.y),0.0).rgb); let lSW=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(-rcp.x,rcp.y),0.0).rgb); let lSE=lum(textureSampleLevel(src,samp,i.uv+vec2<f32>(rcp.x,rcp.y),0.0).rgb); var dir=vec2<f32>(-((lNW+lNE)-(lSW+lSE)), ((lNW+lSW)-(lNE+lSE))); let rcpDir=min(1.0/(abs(dir.x)+abs(dir.y)+1e-4), 8.0); dir=clamp(dir*rcpDir,vec2<f32>(-8.0),vec2<f32>(8.0))*rcp; let rgbA=0.5*(textureSampleLevel(src,samp,i.uv+dir*(1.0/3.0-0.5),0.0).rgb+textureSampleLevel(src,samp,i.uv+dir*(2.0/3.0-0.5),0.0).rgb); let rgbB=rgbA*0.5+0.25*(textureSampleLevel(src,samp,i.uv+dir*-0.5,0.0).rgb+textureSampleLevel(src,samp,i.uv+dir*0.5,0.0).rgb); let lB=lum(rgbB); let outc=select(rgbA,rgbB,lB<lMin||lB>lMax); return vec4<f32>(outc,1.0); }"# }


fn decode_rgbe(bytes:&[u8])->(u32,u32,Vec<f32>){
    let mut i=0usize;
    let mut line = |i:&mut usize|->String{ let mut s=String::new(); while *i<bytes.len() && bytes[*i]!=10 { s.push(bytes[*i] as char); *i+=1; } *i+=1; s };
    let header=line(&mut i); if header!="#?RADIANCE" && header!="#?RGBE" { panic!("bad hdr"); }
    loop { let l=line(&mut i); if l.is_empty() { break; } }
    let size=line(&mut i);
    let mut w=0u32; let mut h=0u32;
    let parts:Vec<&str>=size.split_whitespace().collect();
    for idx in 0..parts.len(){ if parts[idx]=="-Y" && idx+1<parts.len(){ h=parts[idx+1].parse().unwrap_or(0); } if parts[idx]=="+X" && idx+1<parts.len(){ w=parts[idx+1].parse().unwrap_or(0); } }
    let mut data=vec![0f32; (w*h*4) as usize];
    for y in 0..h as usize {
        if i+4>bytes.len(){break;}
        let rgbe=[bytes[i],bytes[i+1],bytes[i+2],bytes[i+3]]; i+=4;
        if rgbe[0]==2 && rgbe[1]==2 && (rgbe[2]&0x80)==0 {
            let scanline_w=((rgbe[2] as usize)<<8)|(rgbe[3] as usize);
            let mut scan=vec![0u8; scanline_w*4];
            for c in 0..4 { let mut p=0usize; while p<scanline_w { let v=bytes[i]; i+=1; if v>128 { let n=(v-128) as usize; let val=bytes[i]; i+=1; for _ in 0..n { if p<scanline_w { scan[c*scanline_w+p]=val; p+=1; } } } else { let n=v as usize; for _ in 0..n { if p<scanline_w { scan[c*scanline_w+p]=bytes[i]; i+=1; p+=1; } } } } }
            for x in 0..w as usize { let r=scan[x] as f32; let g=scan[w as usize+x] as f32; let b=scan[2*w as usize+x] as f32; let e=scan[3*w as usize+x] as f32; let idx=(y*w as usize+x)*4; if e>0.0 { let f=2.0f32.powf(e-128.0-8.0); data[idx]=r*f; data[idx+1]=g*f; data[idx+2]=b*f; data[idx+3]=1.0; } else { data[idx+3]=1.0; } }
        } else {
            i-=4;
            for x in 0..w as usize { let r=bytes[i] as f32; let g=bytes[i+1] as f32; let b=bytes[i+2] as f32; let e=bytes[i+3] as f32; i+=4; let idx=(y*w as usize+x)*4; if e>0.0 { let f=2.0f32.powf(e-128.0-8.0); data[idx]=r*f; data[idx+1]=g*f; data[idx+2]=b*f; data[idx+3]=1.0; } else { data[idx+3]=1.0; } }
        }
    }
    (w,h,data)
}
fn load_hdr_texture(device:&wgpu::Device, queue:&wgpu::Queue, path:&std::path::Path)->wgpu::TextureView {
    let bytes = std::fs::read(path).expect("hdr read");
    let (w,h,data)=decode_rgbe(&bytes);
    let mut rgba16: Vec<u16> = Vec::with_capacity((w*h*4) as usize);
    for v in &data { rgba16.push(half::f16::from_f32(*v).to_bits()); }
    let tex = device.create_texture(&wgpu::TextureDescriptor{label:Some("hdr_env"),size:wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba16Float,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]});
    queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&tex,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, bytemuck::cast_slice(&rgba16), wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(8*w),rows_per_image:Some(h)}, wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1});
    tex.create_view(&Default::default())
}
fn make_tex(device:&wgpu::Device,w:u32,h:u32,fmt:wgpu::TextureFormat,usage:wgpu::TextureUsages)->wgpu::Texture{
    device.create_texture(&wgpu::TextureDescriptor{label:None,size:wgpu::Extent3d{width:w.max(1),height:h.max(1),depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:fmt,usage,view_formats:&[]})
}

fn generate_brdf_lut()->(u32,u32,Vec<u16>){
    let size=256u32; let mut out=vec![0u16;(size*size*2) as usize];
    fn radical_inverse_vdc(mut bits:u32)->f32{ bits=(bits<<16)|(bits>>16); bits=((bits&0x55555555)<<1)|((bits&0xAAAAAAAA)>>1); bits=((bits&0x33333333)<<2)|((bits&0xCCCCCCCC)>>2); bits=((bits&0x0F0F0F0F)<<4)|((bits&0xF0F0F0F0)>>4); bits=((bits&0x00FF00FF)<<8)|((bits&0xFF00FF00)>>8); bits as f32 * 2.328_306_4e-10 }
    fn hammersley(i:u32,n:u32)->[f32;2]{ [i as f32/n as f32, radical_inverse_vdc(i)] }
    fn importance_sample_ggx(xi:[f32;2],n:[f32;3],roughness:f32)->[f32;3]{
        let a=roughness*roughness; let phi=6.2831853*xi[0]; let cos_t=((1.0-xi[1])/(1.0+(a*a-1.0)*xi[1])).sqrt(); let sin_t=(1.0-cos_t*cos_t).max(0.0).sqrt();
        let h=[phi.cos()*sin_t, phi.sin()*sin_t, cos_t];
        let up = if n[2].abs()<0.999 {[0.0,0.0,1.0]} else {[1.0,0.0,0.0]};
        let tx=[up[1]*n[2]-up[2]*n[1], up[2]*n[0]-up[0]*n[2], up[0]*n[1]-up[1]*n[0]];
        let tl=(tx[0]*tx[0]+tx[1]*tx[1]+tx[2]*tx[2]).sqrt().max(1e-5);
        let t=[tx[0]/tl,tx[1]/tl,tx[2]/tl];
        let b=[n[1]*t[2]-n[2]*t[1], n[2]*t[0]-n[0]*t[2], n[0]*t[1]-n[1]*t[0]];
        let s=[t[0]*h[0]+b[0]*h[1]+n[0]*h[2], t[1]*h[0]+b[1]*h[1]+n[1]*h[2], t[2]*h[0]+b[2]*h[1]+n[2]*h[2]];
        let sl=(s[0]*s[0]+s[1]*s[1]+s[2]*s[2]).sqrt().max(1e-5); [s[0]/sl,s[1]/sl,s[2]/sl]
    }
    fn g_schlick_ggx(ndotv:f32, roughness:f32)->f32{ let a=roughness; let k=(a*a)/2.0; ndotv/(ndotv*(1.0-k)+k) }
    fn g_smith(n:[f32;3],v:[f32;3],l:[f32;3],roughness:f32)->f32{ let ndotv=(n[0]*v[0]+n[1]*v[1]+n[2]*v[2]).max(0.0); let ndotl=(n[0]*l[0]+n[1]*l[1]+n[2]*l[2]).max(0.0); g_schlick_ggx(ndotv,roughness)*g_schlick_ggx(ndotl,roughness) }
    for y in 0..size { for x in 0..size {
        let ndotv=((x as f32+0.5)/size as f32).max(0.001); let roughness=((y as f32+0.5)/size as f32).max(0.001);
        let v=[(1.0-ndotv*ndotv).max(0.0).sqrt(),0.0,ndotv]; let n=[0.0,0.0,1.0];
        let mut a=0.0f32; let mut b=0.0f32; let sc=1024u32;
        for i in 0..sc { let xi=hammersley(i,sc); let h=importance_sample_ggx(xi,n,roughness); let vdh=(v[0]*h[0]+v[1]*h[1]+v[2]*h[2]).max(0.0); let l=[2.0*vdh*h[0]-v[0],2.0*vdh*h[1]-v[1],2.0*vdh*h[2]-v[2]]; let ndotl=l[2].max(0.0); let ndoth=h[2].max(0.0); let vdoth=vdh; if ndotl>0.0 { let g=g_smith(n,v,l,roughness); let g_vis=(g*vdoth)/(ndoth*ndotv+0.0001); let fc=(1.0-vdoth).powf(5.0); a+=(1.0-fc)*g_vis; b+=fc*g_vis; } }
        let idx=((y*size+x)*2) as usize; out[idx]=half::f16::from_f32(a/sc as f32).to_bits(); out[idx+1]=half::f16::from_f32(b/sc as f32).to_bits();
    }}
    (size,size,out)
}
fn make_brdf_lut(device:&wgpu::Device, queue:&wgpu::Queue)->wgpu::TextureView{
    let (w,h,data)=generate_brdf_lut();
    let tex=device.create_texture(&wgpu::TextureDescriptor{label:Some("brdf_lut"),size:wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rg16Float,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]});
    queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&tex,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, bytemuck::cast_slice(&data), wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4*w),rows_per_image:Some(h)}, wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1});
    tex.create_view(&Default::default())
}
fn make_gbuf(device:&wgpu::Device,w:u32,h:u32)->GBuffer{
    let u = wgpu::TextureUsages::RENDER_ATTACHMENT|wgpu::TextureUsages::TEXTURE_BINDING;
    GBuffer{
        normal: make_tex(device,w,h,wgpu::TextureFormat::Rgba16Float,u).create_view(&Default::default()),
        albedo: make_tex(device,w,h,wgpu::TextureFormat::Rgba8Unorm,u).create_view(&Default::default()),
        emissive: make_tex(device,w,h,wgpu::TextureFormat::Rgba16Float,u).create_view(&Default::default()),
        velocity: make_tex(device,w,h,wgpu::TextureFormat::Rg16Float,u).create_view(&Default::default()),
        depth: make_tex(device,w,h,wgpu::TextureFormat::Depth24Plus,wgpu::TextureUsages::RENDER_ATTACHMENT|wgpu::TextureUsages::TEXTURE_BINDING).create_view(&Default::default()),
    }
}
fn make_hiz(device:&wgpu::Device,w:u32,h:u32)->HiZ{
    let mips = ((w.max(h) as f32).log2().floor() as u32).max(1)+1;
    let tex = device.create_texture(&wgpu::TextureDescriptor{label:Some("hiz"),size:wgpu::Extent3d{width:w.max(1),height:h.max(1),depth_or_array_layers:1},mip_level_count:mips,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::R32Float,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::STORAGE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]});
    let views = (0..mips).map(|i| tex.create_view(&wgpu::TextureViewDescriptor{base_mip_level:i,mip_level_count:Some(1),..Default::default()})).collect();
    HiZ{texture:tex,views,mips}
}


fn transparent_shader()->&'static str { r#"
struct U { viewProj: mat4x4<f32>, model: mat4x4<f32>, n0:vec4<f32>, n1:vec4<f32>, n2:vec4<f32>, mat:vec4<f32>, mat2:vec4<f32>, cam:vec4<f32>, sunDir:vec4<f32>, sunCol:vec4<f32>, amb:vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var bcTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var nTex: texture_2d<f32>;
@group(0) @binding(4) var mrTex: texture_2d<f32>;
struct VSIn { @location(0) pos:vec3<f32>, @location(1) normal:vec3<f32>, @location(2) uv:vec2<f32> };
struct VSOut { @builtin(position) clip:vec4<f32>, @location(0) normal:vec3<f32>, @location(1) uv:vec2<f32>, @location(2) wp:vec3<f32> };
@vertex fn vs(v:VSIn)->VSOut { var o:VSOut; let wp=u.model*vec4<f32>(v.pos,1.0); o.clip=u.viewProj*wp; let nm=mat3x3<f32>(u.n0.xyz,u.n1.xyz,u.n2.xyz); o.normal=normalize(nm*v.normal); o.uv=v.uv; o.wp=wp.xyz; return o; }
fn D_GGX(N:vec3<f32>,H:vec3<f32>,r:f32)->f32{ let a=r*r; let a2=a*a; let NdotH=max(dot(N,H),0.0); let d=NdotH*NdotH*(a2-1.0)+1.0; return a2/(3.14159265*d*d+0.0001); }
fn G_S(NdotV:f32,r:f32)->f32{ let k=(r+1.0)*(r+1.0)/8.0; return NdotV/(NdotV*(1.0-k)+k); }
fn G_Sm(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,r:f32)->f32{ return G_S(max(dot(N,V),0.0),r)*G_S(max(dot(N,L),0.0),r); }
fn F_S(c:f32,F0:vec3<f32>)->vec3<f32>{ return F0+(1.0-F0)*pow(clamp(1.0-c,0.0,1.0),5.0); }
@fragment fn fs(i:VSOut, @builtin(front_facing) front:bool)->@location(0) vec4<f32> {
  var N=normalize(i.normal); if(!front){N=-N;}
  let bc=textureSample(bcTex,samp,i.uv); let mr=textureSample(mrTex,samp,i.uv);
  let albedo=bc.rgb*u.mat.rgb; let alpha=bc.a*u.mat2.w;
  let metallic=clamp(u.mat.a*mr.b,0.0,1.0); let rough=clamp(u.mat2.x*mr.g,0.04,1.0);
  let V=normalize(u.cam.xyz-i.wp); let L=normalize(u.sunDir.xyz);
  let H=normalize(V+L); let F0=mix(vec3<f32>(0.04),albedo,metallic);
  let spec=(D_GGX(N,H,rough)*G_Sm(N,V,L,rough)*F_S(max(dot(H,V),0.0),F0))/(4.0*max(dot(N,V),0.001)*max(dot(N,L),0.001)+0.0001);
  let kD=(vec3<f32>(1.0)-F_S(max(dot(H,V),0.0),F0))*(1.0-metallic);
  var col=(kD*albedo/3.14159265+spec)*u.sunCol.rgb*u.sunCol.a*max(dot(N,L),0.0);
  col += albedo*u.amb.rgb*0.6;
  col += albedo*u.mat2.yzw;
  let fres=pow(1.0-max(dot(N,V),0.0),3.0);
  let a = clamp(alpha + fres*0.15, 0.02, 0.95);
  return vec4<f32>(col, a);
}
"# }
fn build_pipelines(device:&wgpu::Device, surface_fmt:wgpu::TextureFormat) -> (wgpu::RenderPipeline,wgpu::RenderPipeline,wgpu::ComputePipeline,wgpu::BindGroupLayout,wgpu::BindGroupLayout,wgpu::BindGroupLayout,wgpu::Sampler,wgpu::Sampler){
    let gbuf_sm = device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("gbuf"),source:wgpu::ShaderSource::Wgsl(gbuf_shader().into())});
    let light_sm = device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("light"),source:wgpu::ShaderSource::Wgsl(light_shader().into())});
    let hiz_sm = device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("hiz"),source:wgpu::ShaderSource::Wgsl(hiz_shader().into())});

    let gbuf_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("gbuf_bgl"),entries:&[
        wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::VERTEX|wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
        wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
        wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:5,visibility:wgpu::ShaderStages::VERTEX,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    ]});
    let gbuf_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:Some("gbuf_pl"),bind_group_layouts:&[&gbuf_bgl],push_constant_ranges:&[]});
    let vbuf = [wgpu::VertexBufferLayout{array_stride:std::mem::size_of::<Vertex>() as u64,step_mode:wgpu::VertexStepMode::Vertex,attributes:&wgpu::vertex_attr_array![0=>Float32x3,1=>Float32x3,2=>Float32x2,3=>Uint32x4,4=>Float32x4]}];
    let gbuf_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{
        label:Some("gbuf"),layout:Some(&gbuf_pl),
        vertex:wgpu::VertexState{module:&gbuf_sm,entry_point:Some("vs"),buffers:&vbuf,compilation_options:Default::default()},
        fragment:Some(wgpu::FragmentState{module:&gbuf_sm,entry_point:Some("fs"),targets:&[
            Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:None,write_mask:wgpu::ColorWrites::ALL}),
            Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba8Unorm,blend:None,write_mask:wgpu::ColorWrites::ALL}),
            Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:None,write_mask:wgpu::ColorWrites::ALL}),
            Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rg16Float,blend:None,write_mask:wgpu::ColorWrites::ALL}),
        ],compilation_options:Default::default()}),
        primitive:wgpu::PrimitiveState{topology:wgpu::PrimitiveTopology::TriangleList,cull_mode:None,..Default::default()},
        depth_stencil:Some(wgpu::DepthStencilState{format:wgpu::TextureFormat::Depth24Plus,depth_write_enabled:true,depth_compare:wgpu::CompareFunction::Less,stencil:Default::default(),bias:Default::default()}),
        multisample:Default::default(),multiview:None,cache:None,
    });

    let light_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("light_bgl"),entries:&[
        wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
        wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:5,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::NonFiltering),count:None},
        wgpu::BindGroupLayoutEntry{binding:6,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:7,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison),count:None},
        wgpu::BindGroupLayoutEntry{binding:8,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:9,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
        wgpu::BindGroupLayoutEntry{binding:10,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    ]});
    let light_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:Some("light_pl"),bind_group_layouts:&[&light_bgl],push_constant_ranges:&[]});
    let light_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{
        label:Some("light"),layout:Some(&light_pl),
        vertex:wgpu::VertexState{module:&light_sm,entry_point:Some("vs"),buffers:&[],compilation_options:Default::default()},
        fragment:Some(wgpu::FragmentState{module:&light_sm,entry_point:Some("fs"),targets:&[Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:Some(wgpu::BlendState::REPLACE),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),
        primitive:wgpu::PrimitiveState::default(), depth_stencil:None, multisample:Default::default(), multiview:None, cache:None,
    });

    let hiz_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("hiz_bgl"),entries:&[
        wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::COMPUTE,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::COMPUTE,ty:wgpu::BindingType::StorageTexture{access:wgpu::StorageTextureAccess::WriteOnly,format:wgpu::TextureFormat::R32Float,view_dimension:wgpu::TextureViewDimension::D2},count:None},
    ]});
    let hiz_pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:Some("hiz_pl"),bind_group_layouts:&[&hiz_bgl],push_constant_ranges:&[]});
    let hiz_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor{label:Some("hiz"),layout:Some(&hiz_pl),module:&hiz_sm,entry_point:Some("main"),compilation_options:Default::default(),cache:None});

    let tex_sampler = device.create_sampler(&wgpu::SamplerDescriptor{address_mode_u:wgpu::AddressMode::Repeat,address_mode_v:wgpu::AddressMode::Repeat,mag_filter:wgpu::FilterMode::Linear,min_filter:wgpu::FilterMode::Linear,mipmap_filter:wgpu::FilterMode::Linear,..Default::default()});
    let nearest = device.create_sampler(&wgpu::SamplerDescriptor{mag_filter:wgpu::FilterMode::Nearest,min_filter:wgpu::FilterMode::Nearest,..Default::default()});
    (gbuf_pipeline,light_pipeline,hiz_pipeline,gbuf_bgl,light_bgl,hiz_bgl,tex_sampler,nearest)
}

fn make_rtv(device:&wgpu::Device,w:u32,h:u32,fmt:wgpu::TextureFormat)->wgpu::TextureView{
    make_tex(device,w.max(1),h.max(1),fmt,wgpu::TextureUsages::RENDER_ATTACHMENT|wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_SRC).create_view(&Default::default())
}
fn make_hdr(device:&wgpu::Device,w:u32,h:u32)->wgpu::TextureView{ make_rtv(device,w,h,wgpu::TextureFormat::Rgba16Float) }
fn make_ssr_tex(device:&wgpu::Device,w:u32,h:u32)->wgpu::TextureView{ make_rtv(device,w,h,wgpu::TextureFormat::Rgba16Float) }
fn make_shadow(device:&wgpu::Device)->wgpu::TextureView{
    device.create_texture(&wgpu::TextureDescriptor{label:Some("shadow"),size:wgpu::Extent3d{width:2048,height:2048,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Depth32Float,usage:wgpu::TextureUsages::RENDER_ATTACHMENT|wgpu::TextureUsages::TEXTURE_BINDING,view_formats:&[]}).create_view(&Default::default())
}
fn fullscreen_bgl(device:&wgpu::Device, entries: &[wgpu::BindGroupLayoutEntry])->wgpu::BindGroupLayout{
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:None,entries})
}
fn make_fullscreen_pipeline(device:&wgpu::Device, label:&str, shader:&str, fmt:wgpu::TextureFormat, bgl:&wgpu::BindGroupLayout)->wgpu::RenderPipeline{
    let sm=device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some(label),source:wgpu::ShaderSource::Wgsl(shader.into())});
    let pl=device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[bgl],push_constant_ranges:&[]});
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{label:Some(label),layout:Some(&pl),vertex:wgpu::VertexState{module:&sm,entry_point:Some("vs"),buffers:&[],compilation_options:Default::default()},fragment:Some(wgpu::FragmentState{module:&sm,entry_point:Some("fs"),targets:&[Some(wgpu::ColorTargetState{format:fmt,blend:Some(wgpu::BlendState::REPLACE),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),primitive:wgpu::PrimitiveState::default(),depth_stencil:None,multisample:Default::default(),multiview:None,cache:None})
}
fn build_ssr_pipeline(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
    let sm=device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("ssr"),source:wgpu::ShaderSource::Wgsl(ssr_shader().into())});
    let bgl=device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("ssr_bgl"),entries:&[
        wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
        wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:5,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:6,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
    ]});
    let pl=device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[&bgl],push_constant_ranges:&[]});
    let p=device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{label:Some("ssr"),layout:Some(&pl),
        vertex:wgpu::VertexState{module:&sm,entry_point:Some("vs"),buffers:&[],compilation_options:Default::default()},
        fragment:Some(wgpu::FragmentState{module:&sm,entry_point:Some("fs"),targets:&[Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:Some(wgpu::BlendState::REPLACE),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),
        primitive:wgpu::PrimitiveState::default(),depth_stencil:None,multisample:Default::default(),multiview:None,cache:None});
    (p,bgl)
}
fn build_composite_pipeline(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
    let sm=device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("comp"),source:wgpu::ShaderSource::Wgsl(post_shader().into())});
    let bgl=device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("comp_bgl"),entries:&[
        wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
        wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:5,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:6,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::NonFiltering),count:None},
    ]});
    let pl=device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[&bgl],push_constant_ranges:&[]});
    let p=device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{label:Some("comp"),layout:Some(&pl),
        vertex:wgpu::VertexState{module:&sm,entry_point:Some("vs"),buffers:&[],compilation_options:Default::default()},
        fragment:Some(wgpu::FragmentState{module:&sm,entry_point:Some("fs"),targets:&[Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:Some(wgpu::BlendState::REPLACE),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),
        primitive:wgpu::PrimitiveState::default(),depth_stencil:None,multisample:Default::default(),multiview:None,cache:None});
    (p,bgl)
}
fn rebuild_hiz_bgs(device:&wgpu::Device, hiz_bgl:&wgpu::BindGroupLayout, hiz:&HiZ, depth_view:&wgpu::TextureView) -> Vec<wgpu::BindGroup> {
    let mut bgs = Vec::new();
    // mip0: from depth? Hi-Z shader expects texture_2d<f32> and samples .r. Depth can't be bound as float texture directly in same way.
    // Simpler: we'll copy depth to r32 via a small render or just skip mip0 and use depth directly in SSR later.
    // For now, create Hi-Z chain starting from a depth copy in mip0.
    // We'll just make the chain from mip0..mips-1, mip0 is filled by blit (we'll do it in render).
    for i in 0..hiz.mips.saturating_sub(1) {
        bgs.push(device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:hiz_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:wgpu::BindingResource::TextureView(&hiz.views[i as usize])},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hiz.views[(i+1) as usize])},
        ]}));
    }
    bgs
}


fn depth_to_hiz_shader() -> &'static str { r#"
@group(0) @binding(0) var depthTex: texture_depth_2d;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstSize = textureDimensions(dst);
  if(gid.x>=dstSize.x || gid.y>=dstSize.y){ return; }
  let srcSize = textureDimensions(depthTex);
  let c = clamp(vec2<i32>(gid.xy), vec2<i32>(0), vec2<i32>(srcSize)-1);
  let d = textureLoad(depthTex, c, 0);
  textureStore(dst, vec2<i32>(gid.xy), vec4<f32>(d,0.0,0.0,0.0));
}
"# }

fn load_glb(device:&wgpu::Device, queue:&wgpu::Queue, gbuf_bgl:&wgpu::BindGroupLayout, shadow_bgl:&wgpu::BindGroupLayout, transp_bgl:&wgpu::BindGroupLayout, tex_sampler:&wgpu::Sampler, path:&str)->(Vec<Primitive>, AnimSystem){
    let (doc, buffers, images) = gltf::import(path).expect("load glb");
    let mut anim_sys = AnimSystem::empty();
    let node_count = doc.nodes().count();
    let mut parents: Vec<Option<usize>> = vec![None; node_count];
    for n in doc.nodes() {
        for c in n.children() { parents[c.index()] = Some(n.index()); }
    }
    for n in doc.nodes() {
        let (t, r, s) = n.transform().decomposed();
        anim_sys.nodes.push(NodeData {
            parent: parents[n.index()],
            base_t: glam::Vec3::from_array(t),
            base_r: glam::Quat::from_array(r),
            base_s: glam::Vec3::from_array(s),
            cur_t: glam::Vec3::from_array(t),
            cur_r: glam::Quat::from_array(r),
            cur_s: glam::Vec3::from_array(s),
            world: Mat4::IDENTITY,
        });
    }
    for skin in doc.skins() {
        let reader = skin.reader(|b| Some(&buffers[b.index()]));
        let ibms: Vec<Mat4> = reader.read_inverse_bind_matrices()
            .map(|iter| iter.map(|m| Mat4::from_cols_array_2d(&m)).collect())
            .unwrap_or_else(|| vec![Mat4::IDENTITY; skin.joints().count()]);
        let joints: Vec<usize> = skin.joints().map(|j| j.index()).collect();
        anim_sys.skins.push(SkinData { joints, ibms });
    }
    if let Some(anim) = doc.animations().next() {
        for ch in anim.channels() {
            let reader = ch.reader(|b| Some(&buffers[b.index()]));
            let Some(times) = reader.read_inputs() else { continue };
            let times: Vec<f32> = times.collect();
            if let Some(&max_t) = times.last() { anim_sys.duration = anim_sys.duration.max(max_t); }
            let prop = match reader.read_outputs() {
                Some(gltf::animation::util::ReadOutputs::Translations(v)) => AnimProp::Translation(v.collect()),
                Some(gltf::animation::util::ReadOutputs::Rotations(v)) => AnimProp::Rotation(v.into_f32().collect()),
                Some(gltf::animation::util::ReadOutputs::Scales(v)) => AnimProp::Scale(v.collect()),
                _ => continue,
            };
            anim_sys.channels.push(AnimChannel { node_idx: ch.target().node().index(), times, prop });
        }
    }
    anim_sys.evaluate(0.0);
    let mut linear_img = vec![false; images.len()];
    for mat in doc.materials() {
        if let Some(n) = mat.normal_texture() { linear_img[n.texture().source().index()] = true; }
        if let Some(mr) = mat.pbr_metallic_roughness().metallic_roughness_texture() { linear_img[mr.texture().source().index()] = true; }
    }
    let mut gpu_tex: Vec<Arc<wgpu::TextureView>> = Vec::new();
    for (img_i, img) in images.iter().enumerate() {
        let (rgba,w,h) = match img.format {
            gltf::image::Format::R8G8B8A8 => (img.pixels.clone(), img.width, img.height),
            gltf::image::Format::R8G8B8 => { let mut o=Vec::with_capacity((img.width*img.height*4) as usize); for c in img.pixels.chunks(3){o.extend_from_slice(c); o.push(255);} (o,img.width,img.height) },
            _ => { let mut o=Vec::with_capacity((img.width*img.height*4) as usize); let n=match img.format{gltf::image::Format::R8=>1,gltf::image::Format::R8G8=>2,gltf::image::Format::R8G8B8=>3,gltf::image::Format::R8G8B8A8=>4,gltf::image::Format::R16=>2,gltf::image::Format::R16G16=>4,gltf::image::Format::R16G16B16=>6,gltf::image::Format::R16G16B16A16=>8,gltf::image::Format::R32G32B32FLOAT=>12,gltf::image::Format::R32G32B32A32FLOAT=>16}; for ch in img.pixels.chunks(n){ o.push(ch[0]); o.push(if n>1{ch[1]}else{ch[0]}); o.push(if n>2{ch[2]}else{ch[0]}); o.push(if n>3{ch[3]}else{255}); } (o,img.width,img.height) }
        };
        let fmt = if linear_img.get(img_i).copied().unwrap_or(false) { wgpu::TextureFormat::Rgba8Unorm } else { wgpu::TextureFormat::Rgba8UnormSrgb };
        let mips = ((w.max(h) as f32).log2().floor() as u32 + 1).max(1);
        let tex = device.create_texture(&wgpu::TextureDescriptor{label:Some("tex"),size:wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1},mip_level_count:mips,sample_count:1,dimension:wgpu::TextureDimension::D2,format:fmt,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]});
        let mut cur = rgba;
        let mut cw = w;
        let mut ch = h;
        for level in 0..mips {
            queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&tex,mip_level:level,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, &cur, wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4*cw),rows_per_image:Some(ch)}, wgpu::Extent3d{width:cw,height:ch,depth_or_array_layers:1});
            if level + 1 < mips {
                let nw = (cw / 2).max(1);
                let nh = (ch / 2).max(1);
                let mut next = vec![0u8; (nw * nh * 4) as usize];
                for y in 0..nh {
                    for x in 0..nw {
                        for c in 0..4 {
                            let sx = (x * 2).min(cw - 1);
                            let sx1 = (sx + 1).min(cw - 1);
                            let sy = (y * 2).min(ch - 1);
                            let sy1 = (sy + 1).min(ch - 1);
                            let p00 = cur[((sy * cw + sx) * 4 + c) as usize] as u32;
                            let p10 = cur[((sy * cw + sx1) * 4 + c) as usize] as u32;
                            let p01 = cur[((sy1 * cw + sx) * 4 + c) as usize] as u32;
                            let p11 = cur[((sy1 * cw + sx1) * 4 + c) as usize] as u32;
                            next[((y * nw + x) * 4 + c) as usize] = ((p00 + p10 + p01 + p11 + 2) >> 2) as u8;
                        }
                    }
                }
                cur = next; cw = nw; ch = nh;
            }
        }
        gpu_tex.push(Arc::new(tex.create_view(&Default::default())));
    }
    let white = Arc::new({ let t=device.create_texture(&wgpu::TextureDescriptor{label:Some("w"),size:wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba8UnormSrgb,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]}); queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&t,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All},&[255,255,255,255],wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4),rows_per_image:Some(1)},wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1}); t.create_view(&Default::default())});
    let normal_d = Arc::new({ let t=device.create_texture(&wgpu::TextureDescriptor{label:Some("n"),size:wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba8Unorm,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]}); queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&t,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All},&[128,128,255,255],wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4),rows_per_image:Some(1)},wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1}); t.create_view(&Default::default())});
    let mr_d = Arc::new({ let t=device.create_texture(&wgpu::TextureDescriptor{label:Some("mr"),size:wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba8Unorm,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]}); queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&t,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All},&[255,255,0,255],wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4),rows_per_image:Some(1)},wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1}); t.create_view(&Default::default())});
    let mut prims = Vec::new();
    for scene in doc.scenes() { for node in scene.nodes() { collect_node(device,gbuf_bgl,shadow_bgl,transp_bgl,tex_sampler,&buffers,&gpu_tex,&white,&normal_d,&mr_d,node,Mat4::IDENTITY,&mut prims); } }
    (prims, anim_sys)
}

fn collect_node(device:&wgpu::Device, gbuf_bgl:&wgpu::BindGroupLayout, shadow_bgl:&wgpu::BindGroupLayout, transp_bgl:&wgpu::BindGroupLayout, tex_sampler:&wgpu::Sampler, buffers:&[gltf::buffer::Data], gpu_tex:&[Arc<wgpu::TextureView>], white:&Arc<wgpu::TextureView>, normal_d:&Arc<wgpu::TextureView>, mr_d:&Arc<wgpu::TextureView>, node:gltf::Node, parent:Mat4, out:&mut Vec<Primitive>){
    let local = Mat4::from_cols_array_2d(&node.transform().matrix());
    let world = parent*local;
    if let Some(mesh)=node.mesh() {
        for prim in mesh.primitives() {
            let reader = prim.reader(|b| Some(&buffers[b.index()]));
            let Some(positions)=reader.read_positions() else { continue };
            let positions:Vec<[f32;3]>=positions.collect();
            let normals:Vec<[f32;3]>=reader.read_normals().map(|n| n.collect()).unwrap_or_else(|| vec![[0.0,1.0,0.0];positions.len()]);
            let uvs:Vec<[f32;2]>=reader.read_tex_coords(0).map(|t| t.into_f32().collect()).unwrap_or_else(|| vec![[0.0,0.0];positions.len()]);
            let joints:Vec<[u32;4]>=reader.read_joints(0).map(|j| j.into_u16().map(|x| [x[0] as u32, x[1] as u32, x[2] as u32, x[3] as u32]).collect()).unwrap_or_else(|| vec![[0,0,0,0];positions.len()]);
            let weights:Vec<[f32;4]>=reader.read_weights(0).map(|w| w.into_f32().collect()).unwrap_or_else(|| vec![[0.0,0.0,0.0,0.0];positions.len()]);
            let indices:Vec<u32>=reader.read_indices().map(|i| i.into_u32().collect()).unwrap_or_else(|| (0..positions.len() as u32).collect());
            let mut verts=Vec::with_capacity(positions.len());
            for i in 0..positions.len(){ verts.push(Vertex{pos:positions[i], normal:*normals.get(i).unwrap_or(&[0.0,1.0,0.0]), uv:*uvs.get(i).unwrap_or(&[0.0,0.0]), joints:*joints.get(i).unwrap_or(&[0,0,0,0]), weights:*weights.get(i).unwrap_or(&[0.0,0.0,0.0,0.0])}); }
            let vb=device.create_buffer_init(&wgpu::util::BufferInitDescriptor{label:Some("vb"),contents:bytemuck::cast_slice(&verts),usage:wgpu::BufferUsages::VERTEX});
            let ib=device.create_buffer_init(&wgpu::util::BufferInitDescriptor{label:Some("ib"),contents:bytemuck::cast_slice(&indices),usage:wgpu::BufferUsages::INDEX});
            let mat=prim.material(); let pbr=mat.pbr_metallic_roughness();
            let bc=pbr.base_color_factor(); let mr=pbr.metallic_factor(); let rr=pbr.roughness_factor(); let em=mat.emissive_factor();
            let alpha_mode = match mat.alpha_mode() { gltf::material::AlphaMode::Opaque => 0u32, gltf::material::AlphaMode::Mask => 1u32, gltf::material::AlphaMode::Blend => 2u32 };
            let bc_view=pbr.base_color_texture().and_then(|t| gpu_tex.get(t.texture().source().index())).unwrap_or(white);
            let n_view=mat.normal_texture().and_then(|t| gpu_tex.get(t.texture().source().index())).unwrap_or(normal_d);
            let mr_view=pbr.metallic_roughness_texture().and_then(|t| gpu_tex.get(t.texture().source().index())).unwrap_or(mr_d);
            let gbuf_ub=device.create_buffer(&wgpu::BufferDescriptor{label:Some("gbuf_ub"),size:std::mem::size_of::<GbufUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
            let skin_ub=device.create_buffer_init(&wgpu::util::BufferInitDescriptor{label:Some("skin_ub"),contents:bytemuck::bytes_of(&SkinUniforms::default()),usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST});
            let gbuf_bg=device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("gbuf_bg"),layout:gbuf_bgl,entries:&[
                wgpu::BindGroupEntry{binding:0,resource:gbuf_ub.as_entire_binding()},
                wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(bc_view)},
                wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(tex_sampler)},
                wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(n_view)},
                wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(mr_view)},
                wgpu::BindGroupEntry{binding:5,resource:skin_ub.as_entire_binding()},
            ]});
            let shadow_ub=device.create_buffer(&wgpu::BufferDescriptor{label:Some("shadow_ub"),size:std::mem::size_of::<ShadowUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
            let shadow_bg=device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("shadow_bg"),layout:shadow_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:shadow_ub.as_entire_binding()}]});
            let transp_ub=device.create_buffer(&wgpu::BufferDescriptor{label:Some("transp_ub"),size:std::mem::size_of::<TransparentUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
            let transp_bg=device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("transp_bg"),layout:transp_bgl,entries:&[
                wgpu::BindGroupEntry{binding:0,resource:transp_ub.as_entire_binding()},
                wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(bc_view)},
                wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(tex_sampler)},
                wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(n_view)},
                wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(mr_view)},
            ]});
            out.push(Primitive{vb,ib,index_count:indices.len() as u32,model:world,prev_model:world,base_color:bc,metallic:mr,roughness:rr,emissive:em,alpha_mode,gbuf_bg,gbuf_ub,skin_ub,skin_idx:node.skin().map(|s| s.index()),node_idx:node.index(),shadow_bg,shadow_ub,transp_bg,transp_ub});
        }
    }
    for child in node.children(){ collect_node(device,gbuf_bgl,shadow_bgl,transp_bgl,tex_sampler,buffers,gpu_tex,white,normal_d,mr_d,child,world,out); }
}


struct App { state: Option<GpuState> }

fn build_shadow_pipeline(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let sm=device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("shadow"),source:wgpu::ShaderSource::Wgsl(shadow_shader().into())});
  let bgl=device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("shadow_bgl"),entries:&[wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::VERTEX,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None}]});
  let pl=device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[&bgl],push_constant_ranges:&[]});
  let vbuf=[wgpu::VertexBufferLayout{array_stride:std::mem::size_of::<Vertex>() as u64,step_mode:wgpu::VertexStepMode::Vertex,attributes:&wgpu::vertex_attr_array![0=>Float32x3,1=>Float32x3,2=>Float32x2,3=>Uint32x4,4=>Float32x4]}];
  let p=device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{label:Some("shadow"),layout:Some(&pl),vertex:wgpu::VertexState{module:&sm,entry_point:Some("vs"),buffers:&vbuf,compilation_options:Default::default()},fragment:None,primitive:wgpu::PrimitiveState{topology:wgpu::PrimitiveTopology::TriangleList,cull_mode:Some(wgpu::Face::Back),..Default::default()},depth_stencil:Some(wgpu::DepthStencilState{format:wgpu::TextureFormat::Depth32Float,depth_write_enabled:true,depth_compare:wgpu::CompareFunction::Less,stencil:Default::default(),bias:wgpu::DepthBiasState{constant:2,slope_scale:2.0,clamp:0.0}}),multisample:Default::default(),multiview:None,cache:None});
  (p,bgl)
}

fn build_taa(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let bgl=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  (make_fullscreen_pipeline(device,"taa",taa_shader(),wgpu::TextureFormat::Rgba16Float,&bgl),bgl)
}



fn ssgi_denoise_shader()->&'static str { r#"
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
}
"# }
fn build_ssgi_denoise(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let bgl=device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("ssgi_dn_bgl"),entries:&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]});
  (make_fullscreen_pipeline(device,"ssgi_denoise",ssgi_denoise_shader(),wgpu::TextureFormat::Rgba16Float,&bgl),bgl)
}
fn build_ssgi_temporal(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let bgl=device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("ssgi_t_bgl"),entries:&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]});
  (make_fullscreen_pipeline(device,"ssgi_temporal",ssgi_temporal_shader(),wgpu::TextureFormat::Rgba16Float,&bgl),bgl)
}
fn build_ssgi(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let bgl=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  (make_fullscreen_pipeline(device,"ssgi",ssgi_shader(),wgpu::TextureFormat::Rgba16Float,&bgl),bgl)
}
fn build_add_blend(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let shader=r#"
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ return vec4<f32>(textureSampleLevel(src,samp,i.uv,0.0).rgb, 1.0); }
"#;
  let bgl=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  let sm=device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("add_blend"),source:wgpu::ShaderSource::Wgsl(shader.into())});
  let pl=device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[&bgl],push_constant_ranges:&[]});
  let p=device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{label:Some("add_blend"),layout:Some(&pl),vertex:wgpu::VertexState{module:&sm,entry_point:Some("vs"),buffers:&[],compilation_options:Default::default()},fragment:Some(wgpu::FragmentState{module:&sm,entry_point:Some("fs"),targets:&[Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:Some(wgpu::BlendState{color:wgpu::BlendComponent{src_factor:wgpu::BlendFactor::One,dst_factor:wgpu::BlendFactor::One,operation:wgpu::BlendOperation::Add},alpha:wgpu::BlendComponent{src_factor:wgpu::BlendFactor::One,dst_factor:wgpu::BlendFactor::One,operation:wgpu::BlendOperation::Add}}),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),primitive:wgpu::PrimitiveState::default(),depth_stencil:None,multisample:Default::default(),multiview:None,cache:None});
  (p,bgl)
}
fn build_ssao(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let bgl=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:false},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  (make_fullscreen_pipeline(device,"ssao",ssao_shader(),wgpu::TextureFormat::Rgba8Unorm,&bgl),bgl)
}
fn build_bloom(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::RenderPipeline,wgpu::BindGroupLayout,wgpu::BindGroupLayout){
  let bgl_t=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  let pt=make_fullscreen_pipeline(device,"bloom_t",bloom_threshold_shader(),wgpu::TextureFormat::Rgba16Float,&bgl_t);
  let bgl_b2=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  let pb=make_fullscreen_pipeline(device,"bloom_b",bloom_blur_shader(),wgpu::TextureFormat::Rgba16Float,&bgl_b2);
  (pt,pb,bgl_t,bgl_b2)
}

fn build_transparent_pipeline(device:&wgpu::Device)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let sm=device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("transp"),source:wgpu::ShaderSource::Wgsl(transparent_shader().into())});
  let bgl=device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("transp_bgl"),entries:&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::VERTEX|wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
    wgpu::BindGroupLayoutEntry{binding:3,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:4,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
  ]});
  let pl=device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[&bgl],push_constant_ranges:&[]});
  let vbuf=[wgpu::VertexBufferLayout{array_stride:std::mem::size_of::<Vertex>() as u64,step_mode:wgpu::VertexStepMode::Vertex,attributes:&wgpu::vertex_attr_array![0=>Float32x3,1=>Float32x3,2=>Float32x2,3=>Uint32x4,4=>Float32x4]}];
  let p=device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{label:Some("transp"),layout:Some(&pl),vertex:wgpu::VertexState{module:&sm,entry_point:Some("vs"),buffers:&vbuf,compilation_options:Default::default()},fragment:Some(wgpu::FragmentState{module:&sm,entry_point:Some("fs"),targets:&[Some(wgpu::ColorTargetState{format:wgpu::TextureFormat::Rgba16Float,blend:Some(wgpu::BlendState::ALPHA_BLENDING),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),primitive:wgpu::PrimitiveState{topology:wgpu::PrimitiveTopology::TriangleList,cull_mode:None,..Default::default()},depth_stencil:Some(wgpu::DepthStencilState{format:wgpu::TextureFormat::Depth24Plus,depth_write_enabled:false,depth_compare:wgpu::CompareFunction::Less,stencil:Default::default(),bias:Default::default()}),multisample:Default::default(),multiview:None,cache:None});
  (p,bgl)
}
fn build_fxaa(device:&wgpu::Device,surface_fmt:wgpu::TextureFormat)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let bgl=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:2,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  (make_fullscreen_pipeline(device,"fxaa",fxaa_shader(),surface_fmt,&bgl),bgl)
}
fn build_blit(device:&wgpu::Device,surface_fmt:wgpu::TextureFormat)->(wgpu::RenderPipeline,wgpu::BindGroupLayout){
  let shader=r#"
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct VSOut{@builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32>};
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut{ var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=o.pos.xy*vec2<f32>(0.5,-0.5)+0.5; return o; }
@fragment fn fs(i:VSOut)->@location(0) vec4<f32>{ return textureSampleLevel(src,samp,i.uv,0.0); }
"#;
  let bgl=fullscreen_bgl(device,&[
    wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
    wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::FRAGMENT,ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),count:None},
  ]);
  (make_fullscreen_pipeline(device,"blit",shader,surface_fmt,&bgl),bgl)
}

fn build_depth_hiz(device:&wgpu::Device) -> (wgpu::ComputePipeline, wgpu::BindGroupLayout) {
    let sm = device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("depth_hiz"),source:wgpu::ShaderSource::Wgsl(depth_to_hiz_shader().into())});
    let bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("depth_hiz_bgl"),entries:&[
        wgpu::BindGroupLayoutEntry{binding:0,visibility:wgpu::ShaderStages::COMPUTE,ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false},count:None},
        wgpu::BindGroupLayoutEntry{binding:1,visibility:wgpu::ShaderStages::COMPUTE,ty:wgpu::BindingType::StorageTexture{access:wgpu::StorageTextureAccess::WriteOnly,format:wgpu::TextureFormat::R32Float,view_dimension:wgpu::TextureViewDimension::D2},count:None},
    ]});
    let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:None,bind_group_layouts:&[&bgl],push_constant_ranges:&[]});
    let p = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor{label:Some("depth_hiz"),layout:Some(&pl),module:&sm,entry_point:Some("main"),compilation_options:Default::default(),cache:None});
    (p,bgl)
}

impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop:&ActiveEventLoop) {
        if self.state.is_some() { return; }
        let window = Arc::new(event_loop.create_window(Window::default_attributes().with_title("FourJS House — Native Rust+wgpu (GBuffer)").with_inner_size(PhysicalSize::new(1280u32,720u32))).unwrap());
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor{backends:wgpu::Backends::all(), ..Default::default()});
        let surface = instance.create_surface(window.clone()).unwrap();
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions{power_preference:wgpu::PowerPreference::HighPerformance,compatible_surface:Some(&surface),force_fallback_adapter:false})).expect("adapter");
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor{label:Some("dev"),required_features:wgpu::Features::empty(),required_limits:wgpu::Limits::default(),memory_hints:Default::default()}, None)).expect("device");
        let caps = surface.get_capabilities(&adapter);
        let format = caps.formats.iter().copied().find(|f| f.is_srgb()).unwrap_or(caps.formats[0]);
        let size = window.inner_size();
        let config = wgpu::SurfaceConfiguration{usage:wgpu::TextureUsages::RENDER_ATTACHMENT,format,width:size.width.max(1),height:size.height.max(1),present_mode:wgpu::PresentMode::AutoNoVsync,alpha_mode:caps.alpha_modes[0],view_formats:vec![],desired_maximum_frame_latency:2};
        surface.configure(&device,&config);
        let gbuf = make_gbuf(&device,config.width,config.height);
        let hiz = make_hiz(&device,config.width,config.height);
        let (gbuf_pipeline,light_pipeline,hiz_pipeline,gbuf_bgl,light_bgl,hiz_bgl,tex_sampler,nearest) = build_pipelines(&device,format);
        let (depth_hiz_p, depth_hiz_bgl) = build_depth_hiz(&device);
        let (ssr_pipeline, ssr_bgl) = build_ssr_pipeline(&device);
        let (composite_pipeline, composite_bgl) = build_composite_pipeline(&device);
        let (shadow_pipeline, shadow_bgl) = build_shadow_pipeline(&device);
        let (taa_pipeline, taa_bgl) = build_taa(&device);
        let (ssao_pipeline, ssao_bgl) = build_ssao(&device);
        let (ssgi_pipeline, ssgi_bgl) = build_ssgi(&device);
        let (ssgi_temporal_pipeline, ssgi_temporal_bgl) = build_ssgi_temporal(&device);
        let (ssgi_denoise_pipeline, ssgi_denoise_bgl) = build_ssgi_denoise(&device);
        let (add_blend_pipeline, add_blend_bgl) = build_add_blend(&device);
        let (transp_pipeline, transp_bgl) = build_transparent_pipeline(&device);
        let (bloom_threshold_pipeline, bloom_blur_pipeline, bloom_bgl, bloom_blur_bgl) = build_bloom(&device);
        let (fxaa_pipeline, fxaa_bgl) = build_fxaa(&device, format);
        let (blit_pipeline, blit_bgl) = build_blit(&device, format);
        let shadow_sampler = device.create_sampler(&wgpu::SamplerDescriptor{compare:Some(wgpu::CompareFunction::LessEqual),mag_filter:wgpu::FilterMode::Linear,min_filter:wgpu::FilterMode::Linear,..Default::default()});
        let hdr = make_hdr(&device,config.width,config.height);
        let ssr = make_ssr_tex(&device,config.width,config.height);
        let ssao_tex = make_rtv(&device,config.width,config.height,wgpu::TextureFormat::Rgba8Unorm);
        let ssgi_tex = make_rtv(&device,config.width,config.height,wgpu::TextureFormat::Rgba16Float);
        let ssgi_a = make_rtv(&device,config.width,config.height,wgpu::TextureFormat::Rgba16Float);
        let ssgi_b = make_rtv(&device,config.width,config.height,wgpu::TextureFormat::Rgba16Float);
        let ssgi_denoised = make_rtv(&device,config.width,config.height,wgpu::TextureFormat::Rgba16Float);
        let bloom_a = make_rtv(&device,config.width/2,config.height/2,wgpu::TextureFormat::Rgba16Float);
        let bloom_b = make_rtv(&device,config.width/2,config.height/2,wgpu::TextureFormat::Rgba16Float);
        let taa_a = make_hdr(&device,config.width,config.height);
        let taa_b = make_hdr(&device,config.width,config.height);
        let shadow_map = make_shadow(&device);
        let glb_path = std::env::args().nth(1).unwrap_or_else(|| "../assets/house.glb".to_string());
        println!("Loading GLB: {}", glb_path);
        let env_path = std::path::PathBuf::from(&glb_path).parent().unwrap_or(std::path::Path::new(".")).join("env_1k.hdr");
        let env_view = if env_path.exists() { println!("Loading HDR: {}", env_path.display()); load_hdr_texture(&device,&queue,&env_path) } else { println!("HDR not found, using fallback"); make_rtv(&device,1,1,wgpu::TextureFormat::Rgba16Float) };
        let brdf_view = make_brdf_lut(&device,&queue);
        let (primitives, anim_sys) = load_glb(&device,&queue,&gbuf_bgl,&shadow_bgl,&transp_bgl,&tex_sampler,&glb_path);
        println!("Loaded {} primitives, {} nodes, {} skins, {} anim channels", primitives.len(), anim_sys.nodes.len(), anim_sys.skins.len(), anim_sys.channels.len());
        let light_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("light_ub"),size:std::mem::size_of::<LightUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let ssr_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("ssr_ub"),size:std::mem::size_of::<SsrUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let shadow_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("shadow_ub"),size:std::mem::size_of::<ShadowUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let taa_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("taa_ub"),size:std::mem::size_of::<TaaUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let ssao_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("ssao_ub"),size:std::mem::size_of::<SsaoUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let ssgi_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("ssgi_ub"),size:std::mem::size_of::<SsgiUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let ssgi_temporal_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("ssgi_t_ub"),size:std::mem::size_of::<TaaUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let ssgi_denoise_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("ssgi_dn_ub"),size:16,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let bloom_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("bloom_ub"),size:std::mem::size_of::<BloomUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let fxaa_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("fxaa_ub"),size:std::mem::size_of::<FxaaUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let composite_ub = device.create_buffer(&wgpu::BufferDescriptor{label:Some("comp_ub"),size:std::mem::size_of::<PostUniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
        let light_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("light_bg"),layout:&light_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:light_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&gbuf.normal)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&gbuf.albedo)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.emissive)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::Sampler(&nearest)},
            wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::TextureView(&shadow_map)},
            wgpu::BindGroupEntry{binding:7,resource:wgpu::BindingResource::Sampler(&shadow_sampler)},
            wgpu::BindGroupEntry{binding:8,resource:wgpu::BindingResource::TextureView(&env_view)},
            wgpu::BindGroupEntry{binding:9,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
            wgpu::BindGroupEntry{binding:10,resource:wgpu::BindingResource::TextureView(&brdf_view)},
        ]});
        let hiz_bgs = rebuild_hiz_bgs(&device,&hiz_bgl,&hiz,&gbuf.depth);
        let depth_hiz_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("depth_hiz_bg"),layout:&depth_hiz_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hiz.views[0])},
        ]});
        let ssr_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("ssr_bg"),layout:&ssr_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:ssr_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&gbuf.normal)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&gbuf.albedo)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::TextureView(&hiz.views[0])},
            wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let ssao_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("ssao_bg"),layout:&ssao_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:ssao_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&gbuf.normal)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let ssgi_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("ssgi_bg"),layout:&ssgi_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:ssgi_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&gbuf.normal)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let ssgi_temporal_bg_a = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("ssgi_ta"),layout:&ssgi_temporal_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:ssgi_temporal_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&ssgi_tex)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&ssgi_b)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let ssgi_temporal_bg_b = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("ssgi_tb"),layout:&ssgi_temporal_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:ssgi_temporal_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&ssgi_tex)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&ssgi_a)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let ssgi_denoise_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("ssgi_dn_bg"),layout:&ssgi_denoise_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:ssgi_denoise_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&ssgi_a)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&gbuf.normal)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let bloom_threshold_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("bt_bg"),layout:&bloom_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:bloom_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let bloom_blur_h_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("bbh_bg"),layout:&bloom_blur_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:bloom_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&bloom_a)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let bloom_blur_v_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("bbv_bg"),layout:&bloom_blur_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:bloom_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&bloom_b)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let taa_bg_a = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("taa_a"),layout:&taa_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:taa_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&taa_b)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let taa_bg_b = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("taa_b"),layout:&taa_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:taa_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&taa_a)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.depth)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let fxaa_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("fxaa_bg"),layout:&fxaa_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:fxaa_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&tex_sampler)},
        ]});
        let composite_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("comp_bg"),layout:&composite_bgl,entries:&[
            wgpu::BindGroupEntry{binding:0,resource:composite_ub.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&hdr)},
            wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&ssr)},
            wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&gbuf.albedo)},
            wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&ssao_tex)},
            wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::TextureView(&bloom_a)},
            wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::Sampler(&nearest)},
        ]});
        let shadow_bg = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("shadow_bg"),layout:&shadow_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:shadow_ub.as_entire_binding()}]});
        let shadow_bgs: Vec<wgpu::BindGroup> = primitives.iter().map(|p| device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&shadow_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:shadow_ub.as_entire_binding()}]})).collect();
        let mut director = CinematicDirector::default_shots();
        director.enabled = env_bool("FOURJS_CINEMATIC_CAMERA_ENABLED", director.enabled);
        self.state = Some(GpuState{ window,surface,device,queue,config,gbuf_pipeline,light_pipeline,hiz_pipeline,depth_hiz_pipeline:depth_hiz_p,ssr_pipeline,composite_pipeline,shadow_pipeline,shadow_bgl,taa_pipeline,taa_bgl,ssao_pipeline,ssao_bgl,ssgi_pipeline,ssgi_bgl,ssgi_temporal_pipeline,ssgi_temporal_bgl,ssgi_denoise_pipeline,ssgi_denoise_bgl,add_blend_pipeline,add_blend_bgl,transp_pipeline,transp_bgl,bloom_threshold_pipeline,bloom_blur_pipeline,bloom_bgl,bloom_blur_bgl,fxaa_pipeline,fxaa_bgl,blit_pipeline,blit_bgl,gbuf_bgl,light_bgl,hiz_bgl,depth_hiz_bgl,ssr_bgl,composite_bgl,tex_sampler,nearest,shadow_sampler,gbuf,hiz,hdr,ssr,ssao_tex,ssgi_tex,ssgi_a,ssgi_b,ssgi_denoised,ssgi_history:false,bloom_a,bloom_b,taa_a,taa_b,taa_history:false,shadow_map,shadow_bg,shadow_ub,env_view,brdf_view,light_bg,light_ub,hiz_bgs,depth_hiz_bg,ssr_bg,ssr_ub,composite_bg,composite_ub,taa_bg_a,taa_bg_b,taa_ub,ssao_bg,ssao_ub,ssgi_bg,ssgi_ub,ssgi_temporal_bg_a,ssgi_temporal_bg_b,ssgi_temporal_ub,ssgi_denoise_bg,ssgi_denoise_ub,bloom_threshold_bg,bloom_blur_h_bg,bloom_blur_v_bg,bloom_ub,fxaa_bg,fxaa_ub,primitives,anim_sys,anim_start:Instant::now(),last_frame:Instant::now(),director,fov_deg:42.0,shadow_bgs,cam_target:Vec3::new(0.0,1.2,0.0),cam_r:12.0,cam_theta:0.8,cam_phi:1.1,dragging:false,panning:false,last_mouse:(0.0,0.0),frames:0,fps_timer:Instant::now(),fps:0.0,frame_index:0,prev_vp:Mat4::IDENTITY,cfg:Cinematic::from_env() });
    }
    fn window_event(&mut self, event_loop:&ActiveEventLoop, _id:WindowId, event:WindowEvent) {
        let Some(s)=self.state.as_mut() else { return };
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::Resized(sz)=>{ if sz.width>0 && sz.height>0 {
                s.config.width=sz.width; s.config.height=sz.height; s.surface.configure(&s.device,&s.config);
                s.gbuf=make_gbuf(&s.device,sz.width,sz.height); s.hiz=make_hiz(&s.device,sz.width,sz.height);
                s.hdr=make_hdr(&s.device,sz.width,sz.height); s.ssr=make_ssr_tex(&s.device,sz.width,sz.height);
                s.ssao_tex=make_rtv(&s.device,sz.width,sz.height,wgpu::TextureFormat::Rgba8Unorm);
                s.ssgi_tex=make_rtv(&s.device,sz.width,sz.height,wgpu::TextureFormat::Rgba16Float);
                s.ssgi_a=make_rtv(&s.device,sz.width,sz.height,wgpu::TextureFormat::Rgba16Float);
                s.ssgi_b=make_rtv(&s.device,sz.width,sz.height,wgpu::TextureFormat::Rgba16Float);
                s.ssgi_denoised=make_rtv(&s.device,sz.width,sz.height,wgpu::TextureFormat::Rgba16Float);
                s.bloom_a=make_rtv(&s.device,sz.width/2,sz.height/2,wgpu::TextureFormat::Rgba16Float);
                s.bloom_b=make_rtv(&s.device,sz.width/2,sz.height/2,wgpu::TextureFormat::Rgba16Float);
                s.taa_a=make_hdr(&s.device,sz.width,sz.height); s.taa_b=make_hdr(&s.device,sz.width,sz.height);
                s.light_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.light_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.light_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.gbuf.normal)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.gbuf.albedo)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.emissive)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::Sampler(&s.nearest)},wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::TextureView(&s.shadow_map)},wgpu::BindGroupEntry{binding:7,resource:wgpu::BindingResource::Sampler(&s.shadow_sampler)},wgpu::BindGroupEntry{binding:8,resource:wgpu::BindingResource::TextureView(&s.env_view)},wgpu::BindGroupEntry{binding:9,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)},wgpu::BindGroupEntry{binding:10,resource:wgpu::BindingResource::TextureView(&s.brdf_view)}]});
                s.hiz_bgs=rebuild_hiz_bgs(&s.device,&s.hiz_bgl,&s.hiz,&s.gbuf.depth);
                s.depth_hiz_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.depth_hiz_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.hiz.views[0])}]});
                s.ssr_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssr_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssr_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.gbuf.normal)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.gbuf.albedo)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::TextureView(&s.hiz.views[0])},wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.ssao_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssao_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssao_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.gbuf.normal)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.ssgi_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssgi_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssgi_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.gbuf.normal)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.ssgi_temporal_bg_a=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssgi_temporal_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssgi_temporal_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.ssgi_tex)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.ssgi_b)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.ssgi_temporal_bg_b=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssgi_temporal_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssgi_temporal_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.ssgi_tex)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.ssgi_a)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.ssgi_denoise_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssgi_denoise_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssgi_denoise_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.ssgi_a)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.gbuf.normal)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.ssgi_history=false;
                s.bloom_threshold_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.bloom_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.bloom_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.bloom_blur_h_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.bloom_blur_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.bloom_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.bloom_a)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.bloom_blur_v_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.bloom_blur_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.bloom_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.bloom_b)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.taa_bg_a=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.taa_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.taa_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.taa_b)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.taa_bg_b=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.taa_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.taa_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.taa_a)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.fxaa_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.fxaa_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.fxaa_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
                s.composite_bg=s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.composite_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.composite_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.hdr)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.ssr)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.albedo)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&s.ssao_tex)},wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::TextureView(&s.bloom_a)},wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::Sampler(&s.nearest)}]});
            } },
            WindowEvent::MouseInput{state,button,..}=>{ match button { MouseButton::Left=>s.dragging=state==ElementState::Pressed, MouseButton::Right=>s.panning=state==ElementState::Pressed, _=>{} } },
            WindowEvent::CursorMoved{position,..}=>{ let dx=position.x-s.last_mouse.0; let dy=position.y-s.last_mouse.1; s.last_mouse=(position.x,position.y); if s.dragging { s.cam_theta -= dx as f32*0.005; s.cam_phi=(s.cam_phi - dy as f32*0.005).clamp(0.15,3.0); } if s.panning { let sc=s.cam_r*0.002; s.cam_target += Vec3::new(-dx as f32*sc, dy as f32*sc, 0.0); } },
            WindowEvent::MouseWheel{delta,..}=>{ let d=match delta { MouseScrollDelta::LineDelta(_,y)=>y as f32, MouseScrollDelta::PixelDelta(p)=>p.y as f32*0.01 }; s.cam_r=(s.cam_r*(1.0-d*0.1)).clamp(1.0,80.0); }
            WindowEvent::RedrawRequested => { render(s); }
            _=>{}
        }
    }
    fn about_to_wait(&mut self, _el:&ActiveEventLoop){ if let Some(s)=&self.state { s.window.request_redraw(); } }
}


fn render(s:&mut GpuState) {
    let now = Instant::now();
    let dt = (now - s.last_frame).as_secs_f32().min(0.1);
    s.last_frame = now;
    let elapsed = (now - s.anim_start).as_secs_f32();
    if s.cfg.animation_enabled { s.anim_sys.evaluate(elapsed); }
    let mut pitch = std::f32::consts::FRAC_PI_2 - s.cam_phi;
    s.director.update(dt, &mut s.cam_theta, &mut pitch, &mut s.cam_r, &mut s.cam_target, &mut s.fov_deg);
    s.cam_phi = (std::f32::consts::FRAC_PI_2 - pitch).clamp(0.15, 3.0);

    let frame = match s.surface.get_current_texture() { Ok(f)=>f, Err(wgpu::SurfaceError::Lost)=>{ s.surface.configure(&s.device,&s.config); return; }, Err(wgpu::SurfaceError::OutOfMemory)=>return, Err(_)=>return };
    let swap = frame.texture.create_view(&Default::default());
    let cam_pos = s.cam_target + Vec3::new(s.cam_r*s.cam_phi.sin()*s.cam_theta.sin(), s.cam_r*s.cam_phi.cos(), s.cam_r*s.cam_phi.sin()*s.cam_theta.cos());
    let view_mat = Mat4::look_at_rh(cam_pos, s.cam_target, Vec3::Y);
    let jitter = if s.cfg.taa { let j=halton(s.frame_index%16+1); [(j.0-0.5)*2.0/s.config.width as f32, (j.1-0.5)*2.0/s.config.height as f32] } else { [0.0,0.0] };
    let mut proj = Mat4::perspective_rh(s.fov_deg.to_radians(), s.config.width as f32 / s.config.height.max(1) as f32, 0.1, 200.0);
    proj.z_axis.x += jitter[0]; proj.z_axis.y += jitter[1];
    let vp = proj * view_mat;
    let inv_vp = vp.inverse();

    let sun_angle = (s.cfg.time_of_day - 6.0) / 12.0 * std::f32::consts::PI;
    let sun_dir = Vec3::new(sun_angle.cos()*0.6, sun_angle.sin().max(0.05), 0.4).normalize();
    let day = (sun_dir.y * 1.5 + 0.2).clamp(0.0,1.0);
    let sun_col = [1.0, 0.95*day+0.75*(1.0-day), 0.88*day+0.60*(1.0-day), 2.4*day * s.cfg.sun_intensity];
    let amb = [0.55+0.20*day, 0.58+0.18*day, 0.72+0.10*day, (0.35+0.20*day) * s.cfg.ambient_intensity];
    let shadow_vp = if s.cfg.shadows_enabled {
        let sun_pos = s.cam_target + sun_dir * 30.0;
        let sun_view = Mat4::look_at_rh(sun_pos, s.cam_target, Vec3::Y);
        let sun_proj = Mat4::orthographic_rh(-20.0,20.0,-20.0,20.0,0.5,80.0);
        sun_proj * sun_view
    } else { Mat4::IDENTITY };

    for p in &mut s.primitives {
        if let Some(sk_idx) = p.skin_idx {
            if let Some(sk) = s.anim_sys.skins.get(sk_idx) {
                let mut su = SkinUniforms::default();
                for (j, &j_node) in sk.joints.iter().enumerate().take(128) {
                    let j_world = s.anim_sys.nodes.get(j_node).map(|n| n.world).unwrap_or(Mat4::IDENTITY);
                    let ibm = sk.ibms.get(j).copied().unwrap_or(Mat4::IDENTITY);
                    su.mats[j] = (j_world * ibm).to_cols_array_2d();
                }
                s.queue.write_buffer(&p.skin_ub, 0, bytemuck::bytes_of(&su));
                p.model = Mat4::IDENTITY;
            }
        } else if let Some(n) = s.anim_sys.nodes.get(p.node_idx) {
            p.model = n.world;
        }
        let nm = p.model.inverse().transpose();
        let u = GbufUniforms {
            view_proj: vp.to_cols_array_2d(),
            prev_view_proj: s.prev_vp.to_cols_array_2d(),
            model: p.model.to_cols_array_2d(),
            prev_model: p.prev_model.to_cols_array_2d(),
            normal0:[nm.x_axis.x,nm.x_axis.y,nm.x_axis.z,0.0],
            normal1:[nm.y_axis.x,nm.y_axis.y,nm.y_axis.z,0.0],
            normal2:[nm.z_axis.x,nm.z_axis.y,nm.z_axis.z,0.0],
            mat_params:[p.base_color[0],p.base_color[1],p.base_color[2],p.metallic],
            mat_params2:[p.roughness,p.emissive[0]*(1.0-day*0.8),p.emissive[1]*(1.0-day*0.8),p.emissive[2]*(1.0-day*0.8)],
        };
        s.queue.write_buffer(&p.gbuf_ub, 0, bytemuck::bytes_of(&u));
        p.prev_model = p.model;
    }
    for p in &s.primitives { if p.alpha_mode != 2 { continue; }
        let nm = p.model.inverse().transpose();
        let tu = TransparentUniforms { view_proj: vp.to_cols_array_2d(), model: p.model.to_cols_array_2d(), n0:[nm.x_axis.x,nm.x_axis.y,nm.x_axis.z,0.0], n1:[nm.y_axis.x,nm.y_axis.y,nm.y_axis.z,0.0], n2:[nm.z_axis.x,nm.z_axis.y,nm.z_axis.z,0.0], mat:[p.base_color[0],p.base_color[1],p.base_color[2],p.metallic], mat2:[p.roughness,p.emissive[0],p.emissive[1],p.base_color[3]], cam:[cam_pos.x,cam_pos.y,cam_pos.z,1.0], sun_dir:[sun_dir.x,sun_dir.y,sun_dir.z,0.0], sun_col:sun_col, amb:amb };
        s.queue.write_buffer(&p.transp_ub, 0, bytemuck::bytes_of(&tu));
    }
    let lu = LightUniforms { inv_view_proj: inv_vp.to_cols_array_2d(), shadow_vp: shadow_vp.to_cols_array_2d(), view_proj: vp.to_cols_array_2d(), camera_pos:[cam_pos.x,cam_pos.y,cam_pos.z,1.0], sun_dir:[sun_dir.x,sun_dir.y,sun_dir.z,0.0], sun_color:sun_col, ambient:amb, l0p:[0.9,1.65,2.35,0.0], l0c:[1.0,0.72,0.40,0.9*(1.0-day*0.5)], l1p:[1.6,2.3,1.9,0.0], l1c:[1.0,0.84,0.58,0.8*(1.0-day*0.5)], l2p:[-3.7,0.85,1.9,0.0], l2c:[1.0,0.74,0.45,0.7*(1.0-day*0.5)], screen:[s.config.width as f32, s.config.height as f32, 0.1, 200.0], shadow_params:[if s.cfg.shadows_enabled {1.0} else {0.0}, 0.002, 1.0, 0.0] };
    s.queue.write_buffer(&s.light_ub, 0, bytemuck::bytes_of(&lu));
    let ssru = SsrUniforms { inv_vp: inv_vp.to_cols_array_2d(), vp: vp.to_cols_array_2d(), cam:[cam_pos.x,cam_pos.y,cam_pos.z,1.0], screen:[s.config.width as f32, s.config.height as f32, s.cfg.ssr_max_dist, if s.cfg.ssr_enabled { s.cfg.ssr_strength } else { 0.0 }] };
    s.queue.write_buffer(&s.ssr_ub, 0, bytemuck::bytes_of(&ssru));
    let ssao_u = SsaoUniforms { inv_proj: proj.inverse().to_cols_array_2d(), proj: proj.to_cols_array_2d(), params:[s.cfg.ssao_radius, if s.cfg.ssao_enabled {s.cfg.ssao_strength} else {0.0}, s.config.width as f32, s.config.height as f32] };
    s.queue.write_buffer(&s.ssao_ub, 0, bytemuck::bytes_of(&ssao_u));
    let ssgi_u = SsgiUniforms { inv_vp: inv_vp.to_cols_array_2d(), proj: proj.to_cols_array_2d(), params:[s.cfg.ssgi_radius, if s.cfg.ssgi_enabled {s.cfg.ssgi_strength} else {0.0}, s.frame_index as f32, 0.0] };
    s.queue.write_buffer(&s.ssgi_ub, 0, bytemuck::bytes_of(&ssgi_u));
    let ssgi_tu = TaaUniforms { inv_vp: inv_vp.to_cols_array_2d(), prev_vp: s.prev_vp.to_cols_array_2d(), params:[0.0,0.0,0.0, if s.ssgi_history {0.0} else {1.0}], params2:[0.12,0.0,0.0,0.0] };
    s.queue.write_buffer(&s.ssgi_temporal_ub, 0, bytemuck::bytes_of(&ssgi_tu));
    let bloom_u = BloomUniforms { params:[s.cfg.bloom_threshold, s.cfg.bloom_strength, 1.0/(s.config.width.max(1)/2) as f32, 0.0] };
    s.queue.write_buffer(&s.bloom_ub, 0, bytemuck::bytes_of(&bloom_u));
    let taa_u = TaaUniforms { inv_vp: inv_vp.to_cols_array_2d(), prev_vp: s.prev_vp.to_cols_array_2d(), params:[s.config.width as f32, s.config.height as f32, s.frame_index as f32, if s.frame_index==0 {1.0} else {0.0}], params2:[if s.cfg.taa {0.08} else {1.0}, jitter[0], jitter[1], 0.0] };
    s.queue.write_buffer(&s.taa_ub, 0, bytemuck::bytes_of(&taa_u));
    let fxaa_u = FxaaUniforms { params:[s.config.width as f32, s.config.height as f32, 0.0, 0.0] };
    s.queue.write_buffer(&s.fxaa_ub, 0, bytemuck::bytes_of(&fxaa_u));
    let post_u = PostUniforms { params:[s.cfg.exposure, s.cfg.vignette, s.cfg.chromatic_aberration, s.cfg.film_grain], params2:[s.cfg.saturation, s.cfg.contrast, s.frames as f32 * 0.01, if s.cfg.ssr_enabled {1.0} else {0.0}], params3:[if s.cfg.agx_tonemap {1.0} else {0.0}, 0.0, 0.0, 0.0] };
    s.queue.write_buffer(&s.composite_ub, 0, bytemuck::bytes_of(&post_u));

    let mut enc = s.device.create_command_encoder(&Default::default());
    // Shadow pass
    if s.cfg.shadows_enabled {
        for p in &s.primitives {
            let su = ShadowUniforms { vp: shadow_vp.to_cols_array_2d(), model: p.model.to_cols_array_2d() };
            s.queue.write_buffer(&p.shadow_ub, 0, bytemuck::bytes_of(&su));
        }
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("shadow"), color_attachments:&[], depth_stencil_attachment:Some(wgpu::RenderPassDepthStencilAttachment{view:&s.shadow_map,depth_ops:Some(wgpu::Operations{load:wgpu::LoadOp::Clear(1.0),store:wgpu::StoreOp::Store}),stencil_ops:None}), timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.shadow_pipeline);
        for p in &s.primitives {
            pass.set_bind_group(0,&p.shadow_bg,&[]);
            pass.set_vertex_buffer(0,p.vb.slice(..)); pass.set_index_buffer(p.ib.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..p.index_count,0,0..1);
        }
    }
    // GBuffer
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("gbuf"), color_attachments:&[
            Some(wgpu::RenderPassColorAttachment{view:&s.gbuf.normal,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color{r:0.5,g:0.5,b:1.0,a:1.0}),store:wgpu::StoreOp::Store}}),
            Some(wgpu::RenderPassColorAttachment{view:&s.gbuf.albedo,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}}),
            Some(wgpu::RenderPassColorAttachment{view:&s.gbuf.emissive,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}}),
            Some(wgpu::RenderPassColorAttachment{view:&s.gbuf.velocity,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),store:wgpu::StoreOp::Store}}),
        ], depth_stencil_attachment:Some(wgpu::RenderPassDepthStencilAttachment{view:&s.gbuf.depth,depth_ops:Some(wgpu::Operations{load:wgpu::LoadOp::Clear(1.0),store:wgpu::StoreOp::Store}),stencil_ops:None}), timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.gbuf_pipeline);
        for p in &s.primitives { pass.set_bind_group(0,&p.gbuf_bg,&[]); pass.set_vertex_buffer(0,p.vb.slice(..)); pass.set_index_buffer(p.ib.slice(..), wgpu::IndexFormat::Uint32); pass.draw_indexed(0..p.index_count,0,0..1); }
    }
    // Hi-Z
    { let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor{label:Some("depth_hiz"),timestamp_writes:None}); pass.set_pipeline(&s.depth_hiz_pipeline); pass.set_bind_group(0,&s.depth_hiz_bg,&[]); pass.dispatch_workgroups((s.config.width+7)/8,(s.config.height+7)/8,1); }
    { let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor{label:Some("hiz"),timestamp_writes:None}); pass.set_pipeline(&s.hiz_pipeline); let mut w=s.config.width; let mut h=s.config.height; for bg in &s.hiz_bgs { w=(w/2).max(1); h=(h/2).max(1); pass.set_bind_group(0,bg,&[]); pass.dispatch_workgroups((w+7)/8,(h+7)/8,1); } }
    // SSAO
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("ssao"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.ssao_tex,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::WHITE),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        if s.cfg.ssao_enabled { pass.set_pipeline(&s.ssao_pipeline); pass.set_bind_group(0,&s.ssao_bg,&[]); pass.draw(0..3,0..1); }
    }
    // Lighting -> HDR
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("light"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.hdr,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.light_pipeline); pass.set_bind_group(0,&s.light_bg,&[]); pass.draw(0..3,0..1);
    }
    // SSR
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("ssr"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.ssr,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        if s.cfg.ssr_enabled { pass.set_pipeline(&s.ssr_pipeline); pass.set_bind_group(0,&s.ssr_bg,&[]); pass.draw(0..3,0..1); }
    }
    // SSGI + temporal accumulation
    if s.cfg.ssgi_enabled {
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("ssgi"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.ssgi_tex,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
            pass.set_pipeline(&s.ssgi_pipeline); pass.set_bind_group(0,&s.ssgi_bg,&[]); pass.draw(0..3,0..1);
        }
        let ssgi_out_a = !s.ssgi_history;
        let ssgi_out = if ssgi_out_a { &s.ssgi_a } else { &s.ssgi_b };
        let ssgi_bg_t = if ssgi_out_a { &s.ssgi_temporal_bg_a } else { &s.ssgi_temporal_bg_b };
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("ssgi_temporal"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:ssgi_out,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
            pass.set_pipeline(&s.ssgi_temporal_pipeline); pass.set_bind_group(0,ssgi_bg_t,&[]); pass.draw(0..3,0..1);
        }
        s.ssgi_history = true;
        let dn_params:[f32;4] = [1.0,0.0,0.0,0.0];
        s.queue.write_buffer(&s.ssgi_denoise_ub, 0, bytemuck::cast_slice(&dn_params));
        let dn_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.ssgi_denoise_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.ssgi_denoise_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(ssgi_out)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.gbuf.normal)},wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.depth)},wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("ssgi_denoise"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.ssgi_denoised,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
            pass.set_pipeline(&s.ssgi_denoise_pipeline); pass.set_bind_group(0,&dn_bg,&[]); pass.draw(0..3,0..1);
        }
        let add_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.add_blend_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:wgpu::BindingResource::TextureView(&s.ssgi_denoised)},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        {
            let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("ssgi_blend"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.hdr,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Load,store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
            pass.set_pipeline(&s.add_blend_pipeline); pass.set_bind_group(0,&add_bg,&[]); pass.draw(0..3,0..1);
        }
    }
    // Transparent forward pass
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("transparent"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.hdr,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Load,store:wgpu::StoreOp::Store}})], depth_stencil_attachment:Some(wgpu::RenderPassDepthStencilAttachment{view:&s.gbuf.depth,depth_ops:Some(wgpu::Operations{load:wgpu::LoadOp::Load,store:wgpu::StoreOp::Store}),stencil_ops:None}), timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.transp_pipeline);
        for p in &s.primitives { if p.alpha_mode != 2 { continue; }
            pass.set_bind_group(0, &p.transp_bg, &[]);
            pass.set_vertex_buffer(0, p.vb.slice(..));
            pass.set_index_buffer(p.ib.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..p.index_count, 0, 0..1);
        }
    }
    // TAA
    let taa_out_is_a = !s.taa_history;
    let (taa_bg, taa_out_tex) = if taa_out_is_a { (&s.taa_bg_a, &s.taa_a) } else { (&s.taa_bg_b, &s.taa_b) };
    let post_hdr: &wgpu::TextureView = if s.cfg.taa {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("taa"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:taa_out_tex,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.taa_pipeline); pass.set_bind_group(0,taa_bg,&[]); pass.draw(0..3,0..1);
        taa_out_tex
    } else { &s.hdr };
    // Bloom
    if s.cfg.bloom_enabled {
        let bloom_u2 = BloomUniforms { params:[s.cfg.bloom_threshold, s.cfg.bloom_strength, 1.0/(s.config.width.max(1)/2) as f32, 0.0] };
        s.queue.write_buffer(&s.bloom_ub, 0, bytemuck::bytes_of(&bloom_u2));
        let bloom_t_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.bloom_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.bloom_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(post_hdr)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        { let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("bloom_t"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.bloom_a,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None}); pass.set_pipeline(&s.bloom_threshold_pipeline); pass.set_bind_group(0,&bloom_t_bg,&[]); pass.draw(0..3,0..1); }
        let bloom_u_h = BloomUniforms { params:[s.cfg.bloom_threshold, s.cfg.bloom_strength, 1.0/(s.config.width.max(1)/2) as f32, 0.0] };
        s.queue.write_buffer(&s.bloom_ub, 0, bytemuck::bytes_of(&bloom_u_h));
        let bloom_h_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.bloom_blur_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.bloom_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.bloom_a)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        { let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("bloom_h"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.bloom_b,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None}); pass.set_pipeline(&s.bloom_blur_pipeline); pass.set_bind_group(0,&bloom_h_bg,&[]); pass.draw(0..3,0..1); }
        let bloom_u_v = BloomUniforms { params:[s.cfg.bloom_threshold, s.cfg.bloom_strength, 0.0, 1.0/(s.config.height.max(1)/2) as f32] };
        s.queue.write_buffer(&s.bloom_ub, 0, bytemuck::bytes_of(&bloom_u_v));
        let bloom_v_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.bloom_blur_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.bloom_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(&s.bloom_b)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        { let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("bloom_v"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.bloom_a,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None}); pass.set_pipeline(&s.bloom_blur_pipeline); pass.set_bind_group(0,&bloom_v_bg,&[]); pass.draw(0..3,0..1); }
    } else {
        let _pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("bloom_off"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&s.bloom_a,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
    }


    // Post -> swapchain (uses post_hdr as hdr, but our composite_bg is bound to s.hdr; for TAA we need to rebuild or use taa_out. Simpler: always use s.hdr and if TAA copy? Or just rebuild bg each frame - cheap enough.)
    let post_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.composite_bgl,entries:&[
        wgpu::BindGroupEntry{binding:0,resource:s.composite_ub.as_entire_binding()},
        wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(post_hdr)},
        wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::TextureView(&s.ssr)},
        wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(&s.gbuf.albedo)},
        wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(&s.ssao_tex)},
        wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::TextureView(&s.bloom_a)},
        wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::Sampler(&s.nearest)},
    ]});
    // FXAA optional: render post to hdr then fxaa to swap? For simplicity apply FXAA as a separate pass on swapchain not possible; do FXAA on post_hdr into an intermediate. Simpler: skip FXAA separate pass, do post directly.
    // composite -> temp (Rgba16Float), avoid reading/writing same TAA target
    let post_tmp: &wgpu::TextureView = if s.cfg.taa {
        if taa_out_is_a { &s.taa_b } else { &s.taa_a }
    } else { &s.taa_a };
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("post"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:post_tmp,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.composite_pipeline); pass.set_bind_group(0,&post_bg,&[]); pass.draw(0..3,0..1);
    }
    if s.cfg.fxaa {
        let fxaa_bg2 = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.fxaa_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:s.fxaa_ub.as_entire_binding()},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(post_tmp)},wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("fxaa"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&swap,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.fxaa_pipeline); pass.set_bind_group(0,&fxaa_bg2,&[]); pass.draw(0..3,0..1);
    } else {
        let blit_bg = s.device.create_bind_group(&wgpu::BindGroupDescriptor{label:None,layout:&s.blit_bgl,entries:&[wgpu::BindGroupEntry{binding:0,resource:wgpu::BindingResource::TextureView(post_tmp)},wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::Sampler(&s.tex_sampler)}]});
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("blit"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&swap,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color::BLACK),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:None, timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.blit_pipeline); pass.set_bind_group(0,&blit_bg,&[]); pass.draw(0..3,0..1);
    }

    s.queue.submit([enc.finish()]);
    frame.present();

    s.prev_vp = vp;
    s.taa_history = !s.taa_history;
    s.frame_index = s.frame_index.wrapping_add(1);
    s.frames += 1;
    let now = Instant::now();
    let dt = now.duration_since(s.fps_timer).as_secs_f32();
    if dt >= 0.5 {
        s.fps = s.frames as f32 / dt; s.frames = 0; s.fps_timer = now;
        let aa = if s.cfg.taa { "TAA" } else if s.cfg.fxaa { "FXAA" } else { "Off" };
        s.window.set_title(&format!("FourJS House - Native Rust+wgpu | {:.1} FPS | {} prims | {}x{} | AA:{}", s.fps, s.primitives.len(), s.config.width, s.config.height, aa));
    }
}

fn halton_base(mut index: u32, base: u32) -> f32 { let mut f=1.0; let mut r=0.0; while index>0 { f/=base as f32; r+=f*(index%base) as f32; index/=base; } r }
fn halton(index: u32) -> (f32,f32) { (halton_base(index,2), halton_base(index,3)) }

fn main() {
    env_logger::init();
    let event_loop = EventLoop::new().unwrap();
    event_loop.set_control_flow(ControlFlow::Poll);
    let mut app = App{ state: None };
    event_loop.run_app(&mut app).unwrap();
}
