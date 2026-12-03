struct PostUniform {
    exposure: f32,
    tonemap_mode: u32, // 0 = ACES Filmic, 1 = AgX-like, 2 = Reinhard
    vignette: f32,
    _pad: f32,
};

@group(0) @binding(0) var hdr_tex: texture_2d<f32>;
@group(0) @binding(1) var hdr_sampler: sampler;
@group(0) @binding(2) var<uniform> params: PostUniform;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VsOut {
    var out: VsOut;
    let x = f32((idx << 1u) & 2u);
    let y = f32(idx & 2u);
    out.uv = vec2<f32>(x, y);
    out.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
    return out;
}

fn aces_filmic(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn agx_approx(x: vec3<f32>) -> vec3<f32> {
    let v = max(x, vec3<f32>(0.0));
    let m = v / (v + vec3<f32>(0.95));
    return pow(m, vec3<f32>(0.92));
}

fn reinhard(x: vec3<f32>) -> vec3<f32> {
    return x / (x + vec3<f32>(1.0));
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    var hdr = textureSample(hdr_tex, hdr_sampler, in.uv).rgb * params.exposure;

    // Subtle vignette
    let centered = in.uv - vec2<f32>(0.5);
    let dist = dot(centered, centered);
    hdr *= 1.0 - dist * params.vignette;

    var mapped: vec3<f32>;
    if (params.tonemap_mode == 0u) {
        mapped = aces_filmic(hdr);
    } else if (params.tonemap_mode == 1u) {
        mapped = agx_approx(hdr);
    } else {
        mapped = reinhard(hdr);
    }

    return vec4<f32>(mapped, 1.0);
}
