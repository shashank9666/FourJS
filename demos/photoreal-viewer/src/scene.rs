use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec3};

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
pub struct Vertex {
    pub position: [f32; 3],
    pub normal: [f32; 3],
    pub uv: [f32; 2],
}

impl Vertex {
    pub fn desc() -> wgpu::VertexBufferLayout<'static> {
        wgpu::VertexBufferLayout {
            array_stride: std::mem::size_of::<Vertex>() as wgpu::BufferAddress,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute {
                    offset: 0,
                    shader_location: 0,
                    format: wgpu::VertexFormat::Float32x3,
                },
                wgpu::VertexAttribute {
                    offset: std::mem::size_of::<[f32; 3]>() as wgpu::BufferAddress,
                    shader_location: 1,
                    format: wgpu::VertexFormat::Float32x3,
                },
                wgpu::VertexAttribute {
                    offset: std::mem::size_of::<[f32; 6]>() as wgpu::BufferAddress,
                    shader_location: 2,
                    format: wgpu::VertexFormat::Float32x2,
                },
            ],
        }
    }
}

#[repr(C)]
#[derive(Copy, Clone, Debug, Pod, Zeroable)]
pub struct MaterialUniform {
    pub base_color: [f32; 4],
    pub pbr_params: [f32; 4], // metallic, roughness, ao, emissive_strength
    pub emissive: [f32; 4],   // rgb, pattern_type
}

pub struct MeshData {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
}

pub struct SceneObject {
    pub name: &'static str,
    pub mesh: MeshData,
    pub transform: Mat4,
    pub material: MaterialUniform,
}

pub fn create_sphere(radius: f32, sectors: u32, stacks: u32) -> MeshData {
    let mut vertices = Vec::new();
    let mut indices = Vec::new();

    for i in 0..=stacks {
        let v = i as f32 / stacks as f32;
        let phi = v * std::f32::consts::PI;
        for j in 0..=sectors {
            let u = j as f32 / sectors as f32;
            let theta = u * std::f32::consts::TAU;

            let x = phi.sin() * theta.cos();
            let y = phi.cos();
            let z = phi.sin() * theta.sin();

            vertices.push(Vertex {
                position: [x * radius, y * radius, z * radius],
                normal: [x, y, z],
                uv: [u, v],
            });
        }
    }

    for i in 0..stacks {
        for j in 0..sectors {
            let first = i * (sectors + 1) + j;
            let second = first + sectors + 1;
            indices.push(first);
            indices.push(second);
            indices.push(first + 1);

            indices.push(second);
            indices.push(second + 1);
            indices.push(first + 1);
        }
    }

    MeshData { vertices, indices }
}

pub fn create_box(half_extents: Vec3) -> MeshData {
    let hx = half_extents.x;
    let hy = half_extents.y;
    let hz = half_extents.z;

    #[rustfmt::skip]
    let faces: [([f32; 3], [[f32; 3]; 4]); 6] = [
        ([0.0, 0.0, 1.0],  [[-hx, -hy,  hz], [ hx, -hy,  hz], [ hx,  hy,  hz], [-hx,  hy,  hz]]),
        ([0.0, 0.0, -1.0], [[ hx, -hy, -hz], [-hx, -hy, -hz], [-hx,  hy, -hz], [ hx,  hy, -hz]]),
        ([0.0, 1.0, 0.0],  [[-hx,  hy,  hz], [ hx,  hy,  hz], [ hx,  hy, -hz], [-hx,  hy, -hz]]),
        ([0.0, -1.0, 0.0], [[-hx, -hy, -hz], [ hx, -hy, -hz], [ hx, -hy,  hz], [-hx, -hy,  hz]]),
        ([1.0, 0.0, 0.0],  [[ hx, -hy,  hz], [ hx, -hy, -hz], [ hx,  hy, -hz], [ hx,  hy,  hz]]),
        ([-1.0, 0.0, 0.0], [[-hx, -hy, -hz], [-hx, -hy,  hz], [-hx,  hy,  hz], [-hx,  hy, -hz]]),
    ];

    let uvs = [[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]];
    let mut vertices = Vec::new();
    let mut indices = Vec::new();

    for (normal, corners) in faces {
        let base = vertices.len() as u32;
        for (i, pos) in corners.iter().enumerate() {
            vertices.push(Vertex {
                position: *pos,
                normal,
                uv: uvs[i],
            });
        }
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }

    MeshData { vertices, indices }
}

pub fn build_studio_scene() -> Vec<SceneObject> {
    let mut objects = Vec::new();

    // 1. Marble tile floor
    objects.push(SceneObject {
        name: "Marble Floor",
        mesh: create_box(Vec3::new(18.0, 0.1, 18.0)),
        transform: Mat4::from_translation(Vec3::new(0.0, -0.1, 0.0)),
        material: MaterialUniform {
            base_color: [0.85, 0.84, 0.82, 1.0],
            pbr_params: [0.02, 0.18, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 1.0], // pattern 1 = checker marble
        },
    });

    // 2. Center hero pedestal
    objects.push(SceneObject {
        name: "Dark Basalt Pedestal",
        mesh: create_box(Vec3::new(1.1, 0.45, 1.1)),
        transform: Mat4::from_translation(Vec3::new(0.0, 0.45, 0.0)),
        material: MaterialUniform {
            base_color: [0.12, 0.12, 0.14, 1.0],
            pbr_params: [0.05, 0.55, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        },
    });

    // 3. Hero Chrome Sphere
    objects.push(SceneObject {
        name: "Chrome Sphere",
        mesh: create_sphere(0.85, 64, 48),
        transform: Mat4::from_translation(Vec3::new(0.0, 1.75, 0.0)),
        material: MaterialUniform {
            base_color: [0.95, 0.96, 0.98, 1.0],
            pbr_params: [1.0, 0.05, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        },
    });

    // 4. Gold Sphere
    objects.push(SceneObject {
        name: "Gold Sphere",
        mesh: create_sphere(0.6, 48, 36),
        transform: Mat4::from_translation(Vec3::new(-2.2, 0.6, 0.6)),
        material: MaterialUniform {
            base_color: [1.0, 0.78, 0.34, 1.0],
            pbr_params: [1.0, 0.14, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        },
    });

    // 5. Copper / Rose Gold Sphere
    objects.push(SceneObject {
        name: "Copper Sphere",
        mesh: create_sphere(0.6, 48, 36),
        transform: Mat4::from_translation(Vec3::new(2.2, 0.6, 0.6)),
        material: MaterialUniform {
            base_color: [0.95, 0.52, 0.38, 1.0],
            pbr_params: [1.0, 0.22, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        },
    });

    // 6. Matte Ceramic Sphere
    objects.push(SceneObject {
        name: "Matte Ceramic",
        mesh: create_sphere(0.55, 48, 36),
        transform: Mat4::from_translation(Vec3::new(-1.4, 0.55, -1.7)),
        material: MaterialUniform {
            base_color: [0.88, 0.24, 0.18, 1.0],
            pbr_params: [0.0, 0.38, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        },
    });

    // 7. Emissive Light Bar Accent
    objects.push(SceneObject {
        name: "Warm Light Strip",
        mesh: create_box(Vec3::new(2.4, 0.08, 0.08)),
        transform: Mat4::from_translation(Vec3::new(0.0, 0.08, -2.8)),
        material: MaterialUniform {
            base_color: [1.0, 0.85, 0.65, 1.0],
            pbr_params: [0.0, 0.5, 1.0, 4.5],
            emissive: [1.0, 0.78, 0.48, 0.0],
        },
    });

    // 8. Architectural backdrop wall
    objects.push(SceneObject {
        name: "Backdrop Wall",
        mesh: create_box(Vec3::new(6.0, 3.0, 0.25)),
        transform: Mat4::from_translation(Vec3::new(0.0, 3.0, -4.5)),
        material: MaterialUniform {
            base_color: [0.22, 0.24, 0.28, 1.0],
            pbr_params: [0.05, 0.72, 1.0, 0.0],
            emissive: [0.0, 0.0, 0.0, 0.0],
        },
    });

    objects
}
