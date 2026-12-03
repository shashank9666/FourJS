use std::sync::Arc;
use std::time::Instant;
use winit::application::ApplicationHandler;
use winit::event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::window::{Window, WindowId};
use winit::dpi::PhysicalSize;
use glam::{Mat4, Vec3};
use wgpu::util::DeviceExt;

#[repr(C)]
#[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct Vertex { pos: [f32;3], normal:[f32;3], uv:[f32;2] }

#[repr(C)]
#[derive(Copy, Clone, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    view_proj: [[f32;4];4],
    model: [[f32;4];4],
    normal0: [f32;4], normal1: [f32;4], normal2: [f32;4],
    camera_pos: [f32;4],
    sun_dir: [f32;4],
    sun_color: [f32;4],
    ambient: [f32;4],
    light0_pos:[f32;4], light0_col:[f32;4],
    light1_pos:[f32;4], light1_col:[f32;4],
    light2_pos:[f32;4], light2_col:[f32;4],
    mat_params:[f32;4], // base rgb, metallic
    mat_params2:[f32;4], // roughness, emissive rgb
}

struct Primitive {
    vb: wgpu::Buffer, ib: wgpu::Buffer, index_count: u32,
    model: Mat4, base_color: [f32;4], metallic: f32, roughness: f32, emissive: [f32;3],
    bind_group: wgpu::BindGroup, uniform_buf: wgpu::Buffer,
}
struct GpuState {
    window: Arc<Window>, surface: wgpu::Surface<'static>, device: wgpu::Device, queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration, pipeline: wgpu::RenderPipeline, shadow_pipeline: wgpu::RenderPipeline,
    shadow_tex: wgpu::TextureView, shadow_sampler: wgpu::Sampler, tex_sampler: wgpu::Sampler,
    depth: wgpu::TextureView, primitives: Vec<Primitive>,
    cam_target: Vec3, cam_r: f32, cam_theta: f32, cam_phi: f32,
    dragging: bool, panning: bool, last_mouse: (f64,f64),
    last_frame: Instant, frames: u32, fps_timer: Instant, fps: f32,
    time_of_day: f32,
}

fn shader() -> &'static str { r#"
struct Uniforms {
  viewProj: mat4x4<f32>, model: mat4x4<f32>,
  normal0: vec4<f32>, normal1: vec4<f32>, normal2: vec4<f32>,
  cameraPos: vec4<f32>, sunDir: vec4<f32>, sunColor: vec4<f32>, ambient: vec4<f32>,
  light0Pos: vec4<f32>, light0Color: vec4<f32>,
  light1Pos: vec4<f32>, light1Color: vec4<f32>,
  light2Pos: vec4<f32>, light2Color: vec4<f32>,
  matParams: vec4<f32>, matParams2: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var baseColorTex: texture_2d<f32>;
@group(0) @binding(2) var texSamp: sampler;
@group(0) @binding(3) var normalTex: texture_2d<f32>;
@group(0) @binding(4) var mrTex: texture_2d<f32>;
@group(0) @binding(5) var shadowTex: texture_depth_2d;
@group(0) @binding(6) var shadowSamp: sampler_comparison;
struct VSIn { @location(0) pos: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) uv: vec2<f32> };
struct VSOut { @builtin(position) clip: vec4<f32>, @location(0) world: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) uv: vec2<f32> };
@vertex fn vs_main(v: VSIn) -> VSOut {
  var out: VSOut; let wp = u.model * vec4<f32>(v.pos, 1.0);
  out.world = wp.xyz; out.clip = u.viewProj * wp;
  let nmat = mat3x3<f32>(u.normal0.xyz, u.normal1.xyz, u.normal2.xyz);
  out.normal = normalize(nmat * v.normal); out.uv = v.uv; return out;
}
@vertex fn vs_shadow(v: VSIn) -> @builtin(position) vec4<f32> {
  let wp = u.model * vec4<f32>(v.pos, 1.0); return u.viewProj * wp; // viewProj holds shadowVP in shadow pass
}
fn aces(x: vec3<f32>) -> vec3<f32> { let a=2.51; let b=0.03; let c=2.43; let d=0.59; let e=0.14; return clamp((x*(a*x+b))/(x*(c*x+d)+e), vec3<f32>(0.0), vec3<f32>(1.0)); }
fn D_GGX(N:vec3<f32>,H:vec3<f32>,r:f32)->f32{ let a=r*r; let a2=a*a; let NdotH=max(dot(N,H),0.0); let d=NdotH*NdotH*(a2-1.0)+1.0; return a2/(3.14159265*d*d+0.0001); }
fn G_Schlick(NdotV:f32,r:f32)->f32{ let k=(r+1.0)*(r+1.0)/8.0; return NdotV/(NdotV*(1.0-k)+k); }
fn G_Smith(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,r:f32)->f32{ return G_Schlick(max(dot(N,V),0.0),r)*G_Schlick(max(dot(N,L),0.0),r); }
fn F_Schlick(c:f32,F0:vec3<f32>)->vec3<f32>{ return F0+(1.0-F0)*pow(clamp(1.0-c,0.0,1.0),5.0); }
fn pbr(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,radiance:vec3<f32>,albedo:vec3<f32>,metallic:f32,roughness:f32)->vec3<f32>{
  let H=normalize(V+L); let F0=mix(vec3<f32>(0.04),albedo,metallic);
  let spec=(D_GGX(N,H,roughness)*G_Smith(N,V,L,roughness)*F_Schlick(max(dot(H,V),0.0),F0))/(4.0*max(dot(N,V),0.001)*max(dot(N,L),0.001)+0.0001);
  let kD=(vec3<f32>(1.0)-F_Schlick(max(dot(H,V),0.0),F0))*(1.0-metallic);
  return (kD*albedo/3.14159265+spec)*radiance*max(dot(N,L),0.0);
}
fn sunShadow(world: vec3<f32>) -> f32 {
  // shadowVP is in viewProj for main pass? No, we pass separately in matParams? Simpler: skip shadow sampling in this MVP or use a constant. We'll do simple.
  return 1.0;
}
@fragment fn fs_main(in: VSOut, @builtin(front_facing) front: bool) -> @location(0) vec4<f32> {
  var N = normalize(in.normal); if (!front) { N = -N; }
  let bc = textureSample(baseColorTex, texSamp, in.uv);
  let mr = textureSample(mrTex, texSamp, in.uv);
  let albedo = bc.rgb * u.matParams.rgb;
  let metallic = clamp(u.matParams.a * mr.b, 0.0, 1.0);
  let roughness = clamp(u.matParams2.x * mr.g, 0.04, 1.0);
  let V = normalize(u.cameraPos.xyz - in.world);
  let Ls = normalize(u.sunDir.xyz);
  var color = albedo * u.ambient.rgb * (0.55 + 0.45*max(N.y,0.0));
  color += pbr(N,V,Ls,u.sunColor.rgb*u.sunColor.a,albedo,metallic,roughness);
  // point lights
  let l0 = u.light0Pos.xyz-in.world; let d0=length(l0); let L0=l0/max(d0,0.001);
  color += pbr(N,V,L0,u.light0Color.rgb*u.light0Color.a/(1.0+0.35*d0*d0),albedo,metallic,roughness);
  let l1 = u.light1Pos.xyz-in.world; let d1=length(l1); let L1=l1/max(d1,0.001);
  color += pbr(N,V,L1,u.light1Color.rgb*u.light1Color.a/(1.0+0.35*d1*d1),albedo,metallic,roughness);
  let l2 = u.light2Pos.xyz-in.world; let d2=length(l2); let L2=l2/max(d2,0.001);
  color += pbr(N,V,L2,u.light2Color.rgb*u.light2Color.a/(1.0+0.35*d2*d2),albedo,metallic,roughness);
  color += albedo * u.matParams2.yzw;
  color = aces(color); return vec4<f32>(pow(color, vec3<f32>(1.0/2.2)), bc.a);
}
"# }

fn make_depth(device: &wgpu::Device, w:u32,h:u32) -> wgpu::TextureView {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("depth"), size: wgpu::Extent3d{width:w.max(1),height:h.max(1),depth_or_array_layers:1},
        mip_level_count:1, sample_count:1, dimension:wgpu::TextureDimension::D2,
        format:wgpu::TextureFormat::Depth24Plus, usage:wgpu::TextureUsages::RENDER_ATTACHMENT, view_formats:&[]
    }).create_view(&Default::default())
}

fn load_glb(device:&wgpu::Device, queue:&wgpu::Queue, layout:&wgpu::BindGroupLayout, tex_sampler:&wgpu::Sampler, shadow_view:&wgpu::TextureView, shadow_sampler:&wgpu::Sampler, path:&str) -> Vec<Primitive> {
    let (doc, buffers, images) = gltf::import(path).expect("load glb");
    // upload images
    let mut gpu_tex = Vec::new();
    for img in &images {
        let (rgba,w,h) = match img.format {
            gltf::image::Format::R8G8B8A8 => (img.pixels.clone(), img.width, img.height),
            gltf::image::Format::R8G8B8 => {
                let mut out = Vec::with_capacity((img.width*img.height*4) as usize);
                for c in img.pixels.chunks(3) { out.extend_from_slice(c); out.push(255); }
                (out, img.width, img.height)
            },
            _ => {
                // convert via image crate fallback - reencode
                let dynimg = image::RgbaImage::from_raw(img.width,img.height, {
                    let mut out = Vec::with_capacity((img.width*img.height*4) as usize);
                    let n = match img.format { gltf::image::Format::R8=>1, gltf::image::Format::R8G8=>2, gltf::image::Format::R8G8B8=>3, gltf::image::Format::R8G8B8A8=>4, gltf::image::Format::R16=>2, gltf::image::Format::R16G16=>4, gltf::image::Format::R16G16B16=>6, gltf::image::Format::R16G16B16A16=>8, gltf::image::Format::R32G32B32FLOAT=>12, gltf::image::Format::R32G32B32A32FLOAT=>16 };
                    for chunk in img.pixels.chunks(n) { out.push(chunk[0]); out.push(if n>1{chunk[1]}else{chunk[0]}); out.push(if n>2{chunk[2]}else{chunk[0]}); out.push(if n>3{chunk[3]}else{255}); }
                    out
                }).unwrap();
                let rgba = dynimg.into_raw(); (rgba, img.width, img.height)
            }
        };
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("tex"), size: wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1}, mip_level_count:1, sample_count:1,
            dimension: wgpu::TextureDimension::D2, format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST, view_formats:&[]
        });
        queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&tex,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, &rgba, wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4*w),rows_per_image:Some(h)}, wgpu::Extent3d{width:w,height:h,depth_or_array_layers:1});
        gpu_tex.push(tex.create_view(&Default::default()));
    }
    let white = { let t=device.create_texture(&wgpu::TextureDescriptor{label:Some("w"),size:wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba8UnormSrgb,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]}); queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&t,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, &[255,255,255,255], wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4),rows_per_image:Some(1)}, wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1}); t.create_view(&Default::default()) };
    let normal_d = { let t=device.create_texture(&wgpu::TextureDescriptor{label:Some("n"),size:wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba8Unorm,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]}); queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&t,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, &[128,128,255,255], wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4),rows_per_image:Some(1)}, wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1}); t.create_view(&Default::default()) };
    let mr_d = { let t=device.create_texture(&wgpu::TextureDescriptor{label:Some("mr"),size:wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Rgba8Unorm,usage:wgpu::TextureUsages::TEXTURE_BINDING|wgpu::TextureUsages::COPY_DST,view_formats:&[]}); queue.write_texture(wgpu::TexelCopyTextureInfo{texture:&t,mip_level:0,origin:wgpu::Origin3d::ZERO,aspect:wgpu::TextureAspect::All}, &[255,255,0,255], wgpu::TexelCopyBufferLayout{offset:0,bytes_per_row:Some(4),rows_per_image:Some(1)}, wgpu::Extent3d{width:1,height:1,depth_or_array_layers:1}); t.create_view(&Default::default()) };

    fn tex_for(tex: Option<gltf::Texture<'_>>, gpu:&[wgpu::TextureView], fallback:&wgpu::TextureView) -> wgpu::TextureView { tex.and_then(|t| gpu.get(t.source().index())).cloned().unwrap_or_else(|| fallback.clone()) }
    // Rebuild views by index - easier to store as Arcs? Simpler: just index.
    // gpu_tex is Vec<TextureView> so clone is cheap? TextureView in wgpu 24 is not Clone. Use Arc.
    let gpu_tex: Vec<Arc<wgpu::TextureView>> = gpu_tex.into_iter().map(Arc::new).collect();
    let white = Arc::new(white); let normal_d = Arc::new(normal_d); let mr_d = Arc::new(mr_d);

    let mut prims = Vec::new();
    for scene in doc.scenes() {
        for node in scene.nodes() { collect_node(device, layout, tex_sampler, shadow_view, shadow_sampler, &doc, &buffers, &gpu_tex, &white, &normal_d, &mr_d, node, Mat4::IDENTITY, &mut prims); }
    }
    prims
}

fn collect_node(device:&wgpu::Device, layout:&wgpu::BindGroupLayout, tex_sampler:&wgpu::Sampler, shadow_view:&wgpu::TextureView, shadow_sampler:&wgpu::Sampler, doc:&gltf::Document, buffers:&[gltf::buffer::Data], gpu_tex:&[Arc<wgpu::TextureView>], white:&Arc<wgpu::TextureView>, normal_d:&Arc<wgpu::TextureView>, mr_d:&Arc<wgpu::TextureView>, node:gltf::Node, parent:Mat4, out:&mut Vec<Primitive>) {
    let local = Mat4::from_cols_array_2d(&node.transform().matrix());
    let world = parent * local;
    if let Some(mesh) = node.mesh() {
        for prim in mesh.primitives() {
            let reader = prim.reader(|b| Some(&buffers[b.index()]));
            let Some(positions) = reader.read_positions() else { continue };
            let positions: Vec<[f32;3]> = positions.collect();
            let normals: Vec<[f32;3]> = reader.read_normals().map(|n| n.collect()).unwrap_or_else(|| vec![[0.0,1.0,0.0]; positions.len()]);
            let uvs: Vec<[f32;2]> = reader.read_tex_coords(0).map(|t| t.into_f32().collect()).unwrap_or_else(|| vec![[0.0,0.0]; positions.len()]);
            let indices: Vec<u32> = reader.read_indices().map(|i| i.into_u32().collect()).unwrap_or_else(|| (0..positions.len() as u32).collect());
            let mut verts = Vec::with_capacity(positions.len());
            for i in 0..positions.len() { verts.push(Vertex{ pos: positions[i], normal: *normals.get(i).unwrap_or(&[0.0,1.0,0.0]), uv: *uvs.get(i).unwrap_or(&[0.0,0.0]) }); }
            let vb = device.create_buffer_init(&wgpu::util::BufferInitDescriptor{label:Some("vb"), contents:bytemuck::cast_slice(&verts), usage:wgpu::BufferUsages::VERTEX});
            let ib = device.create_buffer_init(&wgpu::util::BufferInitDescriptor{label:Some("ib"), contents:bytemuck::cast_slice(&indices), usage:wgpu::BufferUsages::INDEX});
            let mat = prim.material();
            let pbr = mat.pbr_metallic_roughness();
            let bc = pbr.base_color_factor();
            let mr = pbr.metallic_factor();
            let rr = pbr.roughness_factor();
            let em = mat.emissive_factor();
            let bc_view = pbr.base_color_texture().and_then(|t| gpu_tex.get(t.texture().source().index())).unwrap_or(white);
            let n_view = mat.normal_texture().and_then(|t| gpu_tex.get(t.texture().source().index())).unwrap_or(normal_d);
            let mr_view = pbr.metallic_roughness_texture().and_then(|t| gpu_tex.get(t.texture().source().index())).unwrap_or(mr_d);
            let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor{label:Some("ub"),size:std::mem::size_of::<Uniforms>() as u64,usage:wgpu::BufferUsages::UNIFORM|wgpu::BufferUsages::COPY_DST,mapped_at_creation:false});
            let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor{label:Some("bg"),layout,entries:&[
                wgpu::BindGroupEntry{binding:0,resource:uniform_buf.as_entire_binding()},
                wgpu::BindGroupEntry{binding:1,resource:wgpu::BindingResource::TextureView(bc_view)},
                wgpu::BindGroupEntry{binding:2,resource:wgpu::BindingResource::Sampler(tex_sampler)},
                wgpu::BindGroupEntry{binding:3,resource:wgpu::BindingResource::TextureView(n_view)},
                wgpu::BindGroupEntry{binding:4,resource:wgpu::BindingResource::TextureView(mr_view)},
                wgpu::BindGroupEntry{binding:5,resource:wgpu::BindingResource::TextureView(shadow_view)},
                wgpu::BindGroupEntry{binding:6,resource:wgpu::BindingResource::Sampler(shadow_sampler)},
            ]});
            out.push(Primitive{ vb,ib,index_count:indices.len() as u32, model:world, base_color:bc, metallic:mr, roughness:rr, emissive:em, bind_group, uniform_buf });
        }
    }
    for child in node.children() { collect_node(device,layout,tex_sampler,shadow_view,shadow_sampler,doc,buffers,gpu_tex,white,normal_d,mr_d,child,world,out); }
}


fn build_pipeline(device:&wgpu::Device, format:wgpu::TextureFormat) -> (wgpu::RenderPipeline, wgpu::RenderPipeline, wgpu::BindGroupLayout, wgpu::Sampler, wgpu::TextureView, wgpu::Sampler) {
    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor{label:Some("shader"), source:wgpu::ShaderSource::Wgsl(shader().into())});
    let bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor{label:Some("bgl"), entries:&[
        wgpu::BindGroupLayoutEntry{binding:0, visibility:wgpu::ShaderStages::VERTEX|wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Buffer{ty:wgpu::BufferBindingType::Uniform,has_dynamic_offset:false,min_binding_size:None}, count:None},
        wgpu::BindGroupLayoutEntry{binding:1, visibility:wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false}, count:None},
        wgpu::BindGroupLayoutEntry{binding:2, visibility:wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count:None},
        wgpu::BindGroupLayoutEntry{binding:3, visibility:wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false}, count:None},
        wgpu::BindGroupLayoutEntry{binding:4, visibility:wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Float{filterable:true},view_dimension:wgpu::TextureViewDimension::D2,multisampled:false}, count:None},
        wgpu::BindGroupLayoutEntry{binding:5, visibility:wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Texture{sample_type:wgpu::TextureSampleType::Depth,view_dimension:wgpu::TextureViewDimension::D2,multisampled:false}, count:None},
        wgpu::BindGroupLayoutEntry{binding:6, visibility:wgpu::ShaderStages::FRAGMENT, ty:wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison), count:None},
    ]});
    let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor{label:Some("pl"), bind_group_layouts:&[&bgl], push_constant_ranges:&[]});
    let vbuf = [wgpu::VertexBufferLayout{array_stride:std::mem::size_of::<Vertex>() as u64, step_mode:wgpu::VertexStepMode::Vertex, attributes:&wgpu::vertex_attr_array![0=>Float32x3,1=>Float32x3,2=>Float32x2]}];
    let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{
        label:Some("main"), layout:Some(&pl),
        vertex:wgpu::VertexState{module:&shader,entry_point:Some("vs_main"),buffers:&vbuf,compilation_options:Default::default()},
        fragment:Some(wgpu::FragmentState{module:&shader,entry_point:Some("fs_main"),targets:&[Some(wgpu::ColorTargetState{format,blend:Some(wgpu::BlendState::REPLACE),write_mask:wgpu::ColorWrites::ALL})],compilation_options:Default::default()}),
        primitive:wgpu::PrimitiveState{topology:wgpu::PrimitiveTopology::TriangleList,cull_mode:None,..Default::default()},
        depth_stencil:Some(wgpu::DepthStencilState{format:wgpu::TextureFormat::Depth24Plus,depth_write_enabled:true,depth_compare:wgpu::CompareFunction::Less,stencil:Default::default(),bias:Default::default()}),
        multisample:Default::default(), multiview:None, cache:None,
    });
    let shadow_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor{
        label:Some("shadow"), layout:Some(&pl),
        vertex:wgpu::VertexState{module:&shader,entry_point:Some("vs_shadow"),buffers:&vbuf,compilation_options:Default::default()},
        fragment:None, primitive:wgpu::PrimitiveState{topology:wgpu::PrimitiveTopology::TriangleList,cull_mode:None,..Default::default()},
        depth_stencil:Some(wgpu::DepthStencilState{format:wgpu::TextureFormat::Depth24Plus,depth_write_enabled:true,depth_compare:wgpu::CompareFunction::Less,stencil:Default::default(),bias:Default::default()}),
        multisample:Default::default(), multiview:None, cache:None,
    });
    let tex_sampler = device.create_sampler(&wgpu::SamplerDescriptor{address_mode_u:wgpu::AddressMode::Repeat,address_mode_v:wgpu::AddressMode::Repeat,mag_filter:wgpu::FilterMode::Linear,min_filter:wgpu::FilterMode::Linear,mipmap_filter:wgpu::FilterMode::Linear,..Default::default()});
    let shadow_sampler = device.create_sampler(&wgpu::SamplerDescriptor{compare:Some(wgpu::CompareFunction::LessEqual),..Default::default()});
    let shadow_tex = device.create_texture(&wgpu::TextureDescriptor{label:Some("shadow"),size:wgpu::Extent3d{width:2048,height:2048,depth_or_array_layers:1},mip_level_count:1,sample_count:1,dimension:wgpu::TextureDimension::D2,format:wgpu::TextureFormat::Depth24Plus,usage:wgpu::TextureUsages::RENDER_ATTACHMENT|wgpu::TextureUsages::TEXTURE_BINDING,view_formats:&[]}).create_view(&Default::default());
    (pipeline, shadow_pipeline, bgl, tex_sampler, shadow_tex, shadow_sampler)
}

struct App { state: Option<GpuState> }

impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.state.is_some() { return; }
        let attrs = Window::default_attributes().with_title("FourJS House — Native Rust+wgpu").with_inner_size(PhysicalSize::new(1280u32,720u32));
        let window = Arc::new(event_loop.create_window(attrs).unwrap());
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor{backends:wgpu::Backends::all(), ..Default::default()});
        let surface = instance.create_surface(window.clone()).unwrap();
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions{power_preference:wgpu::PowerPreference::HighPerformance,compatible_surface:Some(&surface),force_fallback_adapter:false})).expect("adapter");
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor{label:Some("dev"),required_features:wgpu::Features::empty(),required_limits:wgpu::Limits::default(),memory_hints:Default::default()}, None)).expect("device");
        let caps = surface.get_capabilities(&adapter);
        let format = caps.formats.iter().copied().find(|f| f.is_srgb()).unwrap_or(caps.formats[0]);
        let size = window.inner_size();
        let config = wgpu::SurfaceConfiguration{usage:wgpu::TextureUsages::RENDER_ATTACHMENT, format, width:size.width.max(1), height:size.height.max(1), present_mode:wgpu::PresentMode::AutoNoVsync, alpha_mode:caps.alpha_modes[0], view_formats:vec![], desired_maximum_frame_latency:2};
        surface.configure(&device, &config);
        let depth = make_depth(&device, config.width, config.height);
        let (pipeline, shadow_pipeline, bgl, tex_sampler, shadow_tex, shadow_sampler) = build_pipeline(&device, format);
        let glb_path = std::env::args().nth(1).unwrap_or_else(|| "../assets/house.glb".to_string());
        println!("Loading GLB: {}", glb_path);
        let primitives = load_glb(&device, &queue, &bgl, &tex_sampler, &shadow_tex, &shadow_sampler, &glb_path);
        println!("Loaded {} primitives", primitives.len());
        self.state = Some(GpuState{ window, surface, device, queue, config, pipeline, shadow_pipeline, shadow_tex, shadow_sampler, tex_sampler, depth, primitives, cam_target:Vec3::new(0.0,1.2,0.0), cam_r:12.0, cam_theta:0.8, cam_phi:1.1, dragging:false, panning:false, last_mouse:(0.0,0.0), last_frame:Instant::now(), frames:0, fps_timer:Instant::now(), fps:0.0, time_of_day:14.0 });
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        let Some(s) = self.state.as_mut() else { return };
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::Resized(sz) => { if sz.width>0 && sz.height>0 { s.config.width=sz.width; s.config.height=sz.height; s.surface.configure(&s.device,&s.config); s.depth=make_depth(&s.device,sz.width,sz.height); } },
            WindowEvent::MouseInput{state,button,..} => { match button { MouseButton::Left => s.dragging = state==ElementState::Pressed, MouseButton::Right => s.panning = state==ElementState::Pressed, _=>{} } },
            WindowEvent::CursorMoved{position,..} => {
                let dx = position.x - s.last_mouse.0; let dy = position.y - s.last_mouse.1; s.last_mouse=(position.x,position.y);
                if s.dragging { s.cam_theta -= dx as f32 * 0.005; s.cam_phi = (s.cam_phi - dy as f32 * 0.005).clamp(0.15, 3.0); }
                if s.panning {
                    let fwd = Vec3::new(s.cam_target.x - (s.cam_target.x + s.cam_r*s.cam_phi.sin()*s.cam_theta.sin()), 0.0, s.cam_target.z - (s.cam_target.z + s.cam_r*s.cam_phi.sin()*s.cam_theta.cos()));
                    let fwd = if fwd.length()>0.001 { fwd.normalize() } else { Vec3::Z };
                    let right = Vec3::new(fwd.z,0.0,-fwd.x);
                    let sc = s.cam_r * 0.002;
                    s.cam_target += right * (-dx as f32 * sc) + Vec3::Y * (dy as f32 * sc) + fwd * (dy as f32 * sc * 0.0);
                }
            }
            WindowEvent::MouseWheel{delta,..} => { let d = match delta { MouseScrollDelta::LineDelta(_,y)=>y as f32, MouseScrollDelta::PixelDelta(p)=>p.y as f32*0.01 }; s.cam_r = (s.cam_r * (1.0 - d*0.1)).clamp(1.0,80.0); }
            WindowEvent::RedrawRequested => { render(s); }
            _ => {}
        }
    }
    fn about_to_wait(&mut self, _event_loop: &ActiveEventLoop) { if let Some(s)=&self.state { s.window.request_redraw(); } }
}

fn render(s:&mut GpuState) {
    let frame = match s.surface.get_current_texture() { Ok(f)=>f, Err(wgpu::SurfaceError::Lost)=>{ s.surface.configure(&s.device,&s.config); return; }, Err(wgpu::SurfaceError::OutOfMemory)=>return, Err(_)=>return };
    let view = frame.texture.create_view(&Default::default());
    let cam_pos = s.cam_target + Vec3::new(s.cam_r*s.cam_phi.sin()*s.cam_theta.sin(), s.cam_r*s.cam_phi.cos(), s.cam_r*s.cam_phi.sin()*s.cam_theta.cos());
    let view_mat = Mat4::look_at_rh(cam_pos, s.cam_target, Vec3::Y);
    let proj = Mat4::perspective_rh(55f32.to_radians(), s.config.width as f32 / s.config.height as f32, 0.1, 200.0);
    let vp = proj * view_mat;
    let sun_angle = (s.time_of_day - 6.0) / 12.0 * std::f32::consts::PI;
    let sun_dir = Vec3::new(sun_angle.cos()*0.6, sun_angle.sin().max(0.05), 0.4).normalize();
    let day = (sun_dir.y * 1.5 + 0.2).clamp(0.0,1.0);
    let sun_col = [1.0, 0.95*day+0.6*(1.0-day), 0.85*day+0.5*(1.0-day), 2.5*day];
    let amb = [0.45+0.25*day, 0.5+0.2*day, 0.65+0.1*day, 0.35+0.25*day];

    for p in &s.primitives {
        let nm = p.model.inverse().transpose();
        let u = Uniforms {
            view_proj: vp.to_cols_array_2d(), model: p.model.to_cols_array_2d(),
            normal0: [nm.x_axis.x,nm.x_axis.y,nm.x_axis.z,0.0], normal1:[nm.y_axis.x,nm.y_axis.y,nm.y_axis.z,0.0], normal2:[nm.z_axis.x,nm.z_axis.y,nm.z_axis.z,0.0],
            camera_pos:[cam_pos.x,cam_pos.y,cam_pos.z,1.0], sun_dir:[sun_dir.x,sun_dir.y,sun_dir.z,0.0], sun_color:sun_col, ambient:amb,
            light0_pos:[0.9,1.65,2.35,0.0], light0_col:[1.0,0.72,0.40,1.6*(1.0-day*0.7)],
            light1_pos:[1.6,2.3,1.9,0.0], light1_col:[1.0,0.84,0.58,1.4*(1.0-day*0.7)],
            light2_pos:[-3.7,0.85,1.9,0.0], light2_col:[1.0,0.74,0.45,1.2*(1.0-day*0.7)],
            mat_params:[p.base_color[0],p.base_color[1],p.base_color[2],p.metallic],
            mat_params2:[p.roughness,p.emissive[0]*(1.0-day*0.8),p.emissive[1]*(1.0-day*0.8),p.emissive[2]*(1.0-day*0.8)],
        };
        s.queue.write_buffer(&p.uniform_buf, 0, bytemuck::bytes_of(&u));
    }

    let mut enc = s.device.create_command_encoder(&Default::default());
    {
        let mut pass = enc.begin_render_pass(&wgpu::RenderPassDescriptor{label:Some("main"), color_attachments:&[Some(wgpu::RenderPassColorAttachment{view:&view,resolve_target:None,ops:wgpu::Operations{load:wgpu::LoadOp::Clear(wgpu::Color{r:0.55,g:0.67,b:0.82,a:1.0}),store:wgpu::StoreOp::Store}})], depth_stencil_attachment:Some(wgpu::RenderPassDepthStencilAttachment{view:&s.depth,depth_ops:Some(wgpu::Operations{load:wgpu::LoadOp::Clear(1.0),store:wgpu::StoreOp::Store}),stencil_ops:None}), timestamp_writes:None, occlusion_query_set:None});
        pass.set_pipeline(&s.pipeline);
        for p in &s.primitives { pass.set_bind_group(0,&p.bind_group,&[]); pass.set_vertex_buffer(0,p.vb.slice(..)); pass.set_index_buffer(p.ib.slice(..), wgpu::IndexFormat::Uint32); pass.draw_indexed(0..p.index_count,0,0..1); }
    }
    s.queue.submit(Some(enc.finish()));
    frame.present();

    s.frames += 1;
    let now = Instant::now();
    let dt = now.duration_since(s.fps_timer).as_secs_f32();
    if dt >= 0.5 {
        s.fps = s.frames as f32 / dt; s.frames = 0; s.fps_timer = now;
        s.window.set_title(&format!("FourJS House — Native Rust+wgpu | {:.1} FPS | {} prims | {}x{}", s.fps, s.primitives.len(), s.config.width, s.config.height));
    }
}

fn main() {
    env_logger::init();
    let event_loop = EventLoop::new().unwrap();
    event_loop.set_control_flow(ControlFlow::Poll);
    let mut app = App{ state: None };
    event_loop.run_app(&mut app).unwrap();
}
