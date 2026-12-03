struct CameraUniform {
    view_proj: mat4x4<f32>,
    inv_view_proj: mat4x4<f32>,
    camera_pos: vec4<f32>,
};

struct LightUniform {
    sun_dir: vec4<f32>,      // xyz = normalized direction toward sun
    sun_color: vec4<f32>,    // rgb = color, w = intensity
    ibl_params: vec4<f32>,   // x = ibl_intensity, y = sky_zenith_boost, z = ground_bounce, w = unused
    light_view_proj: mat4x4<f32>,
};

struct MaterialUniform {
    base_color: vec4<f32>,   // rgb = albedo, a = alpha
    pbr_params: vec4<f32>,   // x = metallic, y = roughness, z = ao, w = emissive_strength
    emissive: vec4<f32>,     // rgb = emissive color, w = pattern_type (0=solid, 1=checker_marble, 2=brushed)
};

@group(0) @binding(0) var<uniform> camera: CameraUniform;
@group(0) @binding(1) var<uniform> light: LightUniform;
@group(0) @binding(2) var shadow_map: texture_depth_2d;
@group(0) @binding(3) var shadow_sampler: sampler_comparison;

@group(1) @binding(0) var<uniform> material: MaterialUniform;
@group(1) @binding(1) var<uniform> model_matrix: mat4x4<f32>;

struct VertexInput {
    @location(0) position: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
};

struct VertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) shadow_pos: vec4<f32>,
};

const PI: f32 = 3.14159265359;

@vertex
fn vs_main(in: VertexInput) -> VertexOutput {
    var out: VertexOutput;
    let world_pos = model_matrix * vec4<f32>(in.position, 1.0);
    out.world_pos = world_pos.xyz;
    out.world_normal = normalize((model_matrix * vec4<f32>(in.normal, 0.0)).xyz);
    out.uv = in.uv;
    out.clip_position = camera.view_proj * world_pos;
    out.shadow_pos = light.light_view_proj * world_pos;
    return out;
}

@vertex
fn vs_shadow(in: VertexInput) -> @builtin(position) vec4<f32> {
    let world_pos = model_matrix * vec4<f32>(in.position, 1.0);
    return light.light_view_proj * world_pos;
}

// --- Procedural HDR Environment (Sky + Studio Softbox + Ground Bounce) ---
fn sample_env(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    let d = normalize(dir);
    let sun_dir = normalize(light.sun_dir.xyz);
    let up = d.y;

    // Sky gradient
    let horizon = vec3<f32>(0.55, 0.68, 0.85);
    let zenith = vec3<f32>(0.12, 0.28, 0.65) * light.ibl_params.y;
    let ground = vec3<f32>(0.14, 0.12, 0.10) * light.ibl_params.z;

    var env = mix(horizon, zenith, pow(max(up, 0.0), 0.6));
    if (up < 0.0) {
        env = mix(horizon * 0.45, ground, clamp(-up * 2.5, 0.0, 1.0));
    }

    // Studio softbox highlights for crisp photoreal reflections
    let box1 = smoothstep(0.82, 0.96, dot(d, normalize(vec3<f32>(0.5, 0.7, 0.4))));
    let box2 = smoothstep(0.86, 0.98, dot(d, normalize(vec3<f32>(-0.6, 0.5, -0.4))));
    let softbox_fade = 1.0 - roughness * 0.75;
    env += vec3<f32>(2.4, 2.3, 2.1) * box1 * softbox_fade;
    env += vec3<f32>(1.2, 1.5, 2.0) * box2 * softbox_fade;

    // Sun disk / specular lobe
    let sun_dot = max(dot(d, sun_dir), 0.0);
    let sun_sharpness = mix(256.0, 8.0, roughness * roughness);
    let sun_glow = pow(sun_dot, sun_sharpness) * light.sun_color.w * 0.35;
    env += light.sun_color.rgb * sun_glow;

    return env * light.ibl_params.x;
}

// --- Cook-Torrance GGX ---
fn distribution_ggx(n_dot_h: f32, roughness: f32) -> f32 {
    let a = roughness * roughness;
    let a2 = a * a;
    let denom = n_dot_h * n_dot_h * (a2 - 1.0) + 1.0;
    return a2 / max(PI * denom * denom, 0.0001);
}

fn geometry_schlick_ggx(n_dot_v: f32, roughness: f32) -> f32 {
    let r = roughness + 1.0;
    let k = (r * r) / 8.0;
    return n_dot_v / max(n_dot_v * (1.0 - k) + k, 0.0001);
}

fn geometry_smith(n_dot_v: f32, n_dot_l: f32, roughness: f32) -> f32 {
    return geometry_schlick_ggx(n_dot_v, roughness) * geometry_schlick_ggx(n_dot_l, roughness);
}

fn fresnel_schlick(cos_theta: f32, f0: vec3<f32>) -> vec3<f32> {
    return f0 + (1.0 - f0) * pow(clamp(1.0 - cos_theta, 0.0, 1.0), 5.0);
}

fn fresnel_schlick_roughness(cos_theta: f32, f0: vec3<f32>, roughness: f32) -> vec3<f32> {
    return f0 + (max(vec3<f32>(1.0 - roughness), f0) - f0) * pow(clamp(1.0 - cos_theta, 0.0, 1.0), 5.0);
}

fn calc_shadow(shadow_pos: vec4<f32>, n_dot_l: f32) -> f32 {
    let proj = shadow_pos.xyz / shadow_pos.w;
    let uv = proj.xy * vec2<f32>(0.5, -0.5) + vec2<f32>(0.5, 0.5);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || proj.z > 1.0) {
        return 1.0;
    }
    let bias = max(0.0015 * (1.0 - n_dot_l), 0.0004);
    let texel_size = 1.0 / 2048.0;
    var shadow = 0.0;
    for (var x = -1; x <= 1; x++) {
        for (var y = -1; y <= 1; y++) {
            let offset = vec2<f32>(f32(x), f32(y)) * texel_size;
            shadow += textureSampleCompare(shadow_map, shadow_sampler, uv + offset, proj.z - bias);
        }
    }
    return shadow / 9.0;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    var albedo = material.base_color.rgb;
    var roughness = clamp(material.pbr_params.y, 0.04, 1.0);
    let metallic = clamp(material.pbr_params.x, 0.0, 1.0);
    let ao = material.pbr_params.z;

    // Optional procedural surface detail
    let pattern = i32(material.emissive.w + 0.5);
    if (pattern == 1) {
        // Architectural marble tile floor
        let tile = floor(in.world_pos.xz * 0.8);
        let checker = ((i32(tile.x) + i32(tile.y)) & 1);
        let vein = sin(in.world_pos.x * 3.1 + sin(in.world_pos.z * 2.3)) * 0.05;
        if (checker == 0) {
            albedo = albedo * (0.92 + vein);
            roughness = clamp(roughness * 0.85, 0.04, 1.0);
        } else {
            albedo = albedo * (0.45 + vein);
            roughness = clamp(roughness * 1.25, 0.04, 1.0);
        }
    }

    let n = normalize(in.world_normal);
    let v = normalize(camera.camera_pos.xyz - in.world_pos);
    let r = reflect(-v, n);
    let n_dot_v = max(dot(n, v), 0.001);

    let f0 = mix(vec3<f32>(0.04), albedo, metallic);

    // Direct sun light
    let l = normalize(light.sun_dir.xyz);
    let h = normalize(v + l);
    let n_dot_l = max(dot(n, l), 0.0);
    let n_dot_h = max(dot(n, h), 0.0);

    let ndf = distribution_ggx(n_dot_h, roughness);
    let g = geometry_smith(n_dot_v, n_dot_l, roughness);
    let f = fresnel_schlick(max(dot(h, v), 0.0), f0);

    let specular = (ndf * g * f) / max(4.0 * n_dot_v * n_dot_l, 0.001);
    let k_d = (vec3<f32>(1.0) - f) * (1.0 - metallic);
    let radiance = light.sun_color.rgb * light.sun_color.w;
    let shadow = calc_shadow(in.shadow_pos, n_dot_l);

    let direct_lo = (k_d * albedo / PI + specular) * radiance * n_dot_l * shadow;

    // IBL ambient
    let f_ibl = fresnel_schlick_roughness(n_dot_v, f0, roughness);
    let kd_ibl = (vec3<f32>(1.0) - f_ibl) * (1.0 - metallic);
    let irradiance = sample_env(n, 0.95);
    let prefiltered = sample_env(r, roughness);
    let diffuse_ibl = irradiance * albedo * kd_ibl;
    let specular_ibl = prefiltered * f_ibl;
    let ambient = (diffuse_ibl + specular_ibl) * ao;

    let emissive = material.emissive.rgb * material.pbr_params.w;
    let color = ambient + direct_lo + emissive;

    return vec4<f32>(color, material.base_color.a);
}
