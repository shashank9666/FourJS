use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::sync::{Arc, Mutex};

fn parse_texture_format(format: &str) -> wgpu::TextureFormat {
    match format {
        "rgba8unorm" => wgpu::TextureFormat::Rgba8Unorm,
        "rgba8unorm-srgb" => wgpu::TextureFormat::Rgba8UnormSrgb,
        "bgra8unorm" => wgpu::TextureFormat::Bgra8Unorm,
        "bgra8unorm-srgb" => wgpu::TextureFormat::Bgra8UnormSrgb,
        "depth24plus" => wgpu::TextureFormat::Depth24Plus,
        "depth32float" => wgpu::TextureFormat::Depth32Float,
        "rgba16float" => wgpu::TextureFormat::Rgba16Float,
        "rg16float" => wgpu::TextureFormat::Rg16Float,
        _ => wgpu::TextureFormat::Rgba8Unorm,
    }
}

#[napi]
pub struct WgpuInstance {
    instance: wgpu::Instance,
}

#[napi]
impl WgpuInstance {
    #[napi(constructor)]
    pub fn new() -> Self {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::all(),
            ..Default::default()
        });
        Self { instance }
    }

    #[napi]
    pub fn request_adapter(&self, power_preference: Option<String>) -> Result<WgpuAdapter> {
        let pref = match power_preference.as_deref() {
            Some("low-power") => wgpu::PowerPreference::LowPower,
            Some("high-performance") => wgpu::PowerPreference::HighPerformance,
            _ => wgpu::PowerPreference::default(),
        };

        let adapter = pollster::block_on(self.instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: pref,
            compatible_surface: None,
            force_fallback_adapter: false,
        }))
        .ok_or_else(|| Error::from_reason("No suitable wgpu adapter found on this device"))?;

        Ok(WgpuAdapter {
            adapter: Arc::new(adapter),
        })
    }
}

#[napi]
pub struct WgpuAdapter {
    adapter: Arc<wgpu::Adapter>,
}

#[napi]
impl WgpuAdapter {
    #[napi]
    pub fn get_info(&self) -> AdapterInfo {
        let info = self.adapter.get_info();
        AdapterInfo {
            name: info.name,
            vendor: info.vendor,
            device: info.device,
            device_type: format!("{:?}", info.device_type),
            backend: format!("{:?}", info.backend),
        }
    }

    #[napi]
    pub fn request_device(&self) -> Result<WgpuDevice> {
        let mut features = wgpu::Features::empty();
        if self.adapter.features().contains(wgpu::Features::TIMESTAMP_QUERY) {
            features |= wgpu::Features::TIMESTAMP_QUERY;
        }
        let (device, queue) = pollster::block_on(self.adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("FourJS wgpu Device"),
                required_features: features,
                required_limits: wgpu::Limits::default(),
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .map_err(|e| Error::from_reason(format!("Failed to request wgpu device: {e}")))?;

        let timestamp_period = queue.get_timestamp_period();

        Ok(WgpuDevice {
            device: Arc::new(device),
            queue: Arc::new(queue),
            timestamp_period,
        })
    }
}

#[napi(object)]
pub struct AdapterInfo {
    pub name: String,
    pub vendor: u32,
    pub device: u32,
    pub device_type: String,
    pub backend: String,
}

#[napi]
pub struct WgpuDevice {
    device: Arc<wgpu::Device>,
    queue: Arc<wgpu::Queue>,
    timestamp_period: f32,
}

#[napi]
impl WgpuDevice {
    #[napi]
    pub fn create_buffer(&self, size: u32, usage: u32, mapped_at_creation: Option<bool>) -> WgpuBuffer {
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: size as u64,
            usage: wgpu::BufferUsages::from_bits_truncate(usage),
            mapped_at_creation: mapped_at_creation.unwrap_or(false),
        });
        WgpuBuffer {
            buffer: Arc::new(buffer),
        }
    }

    #[napi]
    pub fn create_texture(&self, width: u32, height: u32, format: String, usage: u32) -> WgpuTexture {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: parse_texture_format(&format),
            usage: wgpu::TextureUsages::from_bits_truncate(usage),
            view_formats: &[],
        });
        WgpuTexture {
            texture: Arc::new(texture),
            width,
            height,
        }
    }

    #[napi]
    pub fn create_shader_module(&self, code: String) -> WgpuShaderModule {
        let module = self.device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: None,
            source: wgpu::ShaderSource::Wgsl(code.into()),
        });
        WgpuShaderModule {
            module: Arc::new(module),
        }
    }

    #[napi]
    pub fn create_render_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: None,
        }
    }

    #[napi]
    pub fn create_mesh_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: true },
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let vertex_layout = wgpu::VertexBufferLayout {
            array_stride: 24, // 3 * f32 pos + 3 * f32 normal
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute {
                    offset: 0,
                    shader_location: 0,
                    format: wgpu::VertexFormat::Float32x3,
                },
                wgpu::VertexAttribute {
                    offset: 12,
                    shader_location: 1,
                    format: wgpu::VertexFormat::Float32x3,
                },
            ],
        };

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[vertex_layout],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState {
                cull_mode: Some(wgpu::Face::Back),
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24Plus,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Creates a fullscreen-triangle pipeline with one uniform buffer at binding 0.
    /// Used by the IBL validation harness and other shader-only probes.
    #[napi]
    pub fn create_fullscreen_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Lit-geometry pipeline: uniform buffer at binding 0, 14-float vertices,
    /// depth enabled and two-sided shading for interior architecture.
    #[napi]
    pub fn create_lit_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison),
                    count: None,
                },
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let attribute = |offset: u64, location: u32, format: wgpu::VertexFormat| wgpu::VertexAttribute {
            offset,
            shader_location: location,
            format,
        };
        let vertex_layout = wgpu::VertexBufferLayout {
            array_stride: 56, // pos3 + normal3 + color3 + roughness1 + mat4
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                attribute(0, 0, wgpu::VertexFormat::Float32x3),
                attribute(12, 1, wgpu::VertexFormat::Float32x3),
                attribute(24, 2, wgpu::VertexFormat::Float32x3),
                attribute(36, 3, wgpu::VertexFormat::Float32),
                attribute(40, 4, wgpu::VertexFormat::Float32x4),
            ],
        };

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[vertex_layout],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState {
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24Plus,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Binds uniforms, the sun shadow map and its comparison sampler.
    #[napi]
    pub fn create_lit_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        params: &WgpuBuffer,
        shadow_view: &WgpuTextureView,
        sampler: &WgpuSampler,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&shadow_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
            ],
        });
        Ok(WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        })
    }

    /// Depth-only pipeline for the sun shadow map (same vertex layout as lit).
    #[napi]
    pub fn create_shadow_pipeline(&self, shader: &WgpuShaderModule, vertex_entry: String) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });
        let vertex_layout = wgpu::VertexBufferLayout {
            array_stride: 56,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 36, shader_location: 3, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 40, shader_location: 4, format: wgpu::VertexFormat::Float32x4 },
            ],
        };
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[vertex_layout],
                compilation_options: Default::default(),
            },
            fragment: None,
            primitive: wgpu::PrimitiveState {
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState {
                    constant: 2,
                    slope_scale: 2.0,
                    clamp: 0.0,
                },
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Comparison sampler for PCF shadow lookups.
    #[napi]
    pub fn create_comparison_sampler(&self) -> WgpuSampler {
        let sampler = self.device.create_sampler(&wgpu::SamplerDescriptor {
            label: None,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Linear,
            compare: Some(wgpu::CompareFunction::LessEqual),
            ..Default::default()
        });
        WgpuSampler {
            sampler: Arc::new(sampler),
        }
    }

    /// Creates a bind group for a pipeline whose only binding is a uniform buffer.
    #[napi]
    pub fn create_uniform_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        buffer: &WgpuBuffer,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.buffer.as_entire_binding(),
            }],
        });

        Ok(WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        })
    }

    /// Textured PBR pipeline for GLB rendering: pos3, normal3, uv2 (32-byte stride).
    /// Bindings: 0=uniform, 1=baseColor tex, 2=sampler, 3=normal tex, 4=metallicRoughness tex,
    /// 5=shadow depth tex, 6=comparison sampler.
    #[napi]
    pub fn create_textured_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 5,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 6,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison),
                    count: None,
                },
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let attribute = |offset: u64, location: u32, format: wgpu::VertexFormat| wgpu::VertexAttribute {
            offset, shader_location: location, format,
        };
        let vertex_layout = wgpu::VertexBufferLayout {
            array_stride: 32, // pos3 + normal3 + uv2
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                attribute(0, 0, wgpu::VertexFormat::Float32x3),
                attribute(12, 1, wgpu::VertexFormat::Float32x3),
                attribute(24, 2, wgpu::VertexFormat::Float32x2),
            ],
        };

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[vertex_layout],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: match target_format.as_str() {
                        "rgba16float" => wgpu::TextureFormat::Rgba16Float,
                        _ => wgpu::TextureFormat::Rgba8Unorm,
                    },
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24Plus,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Bind group for create_textured_pipeline.
    #[napi]
    pub fn create_textured_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        params: &WgpuBuffer,
        base_color_view: &WgpuTextureView,
        tex_sampler: &WgpuSampler,
        normal_view: &WgpuTextureView,
        mr_view: &WgpuTextureView,
        shadow_view: &WgpuTextureView,
        shadow_sampler: &WgpuSampler,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&base_color_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&tex_sampler.sampler) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&normal_view.view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&mr_view.view) },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&shadow_view.view) },
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&shadow_sampler.sampler) },
            ],
        });
        Ok(WgpuBindGroup { bind_group: Arc::new(bind_group) })
    }

    /// Depth-only shadow pipeline for 32-byte GLB vertices (pos3, normal3, uv2).
    #[napi]
    pub fn create_textured_shadow_pipeline(&self, shader: &WgpuShaderModule, vertex_entry: String) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });
        let attribute = |offset: u64, location: u32, format: wgpu::VertexFormat| wgpu::VertexAttribute {
            offset, shader_location: location, format,
        };
        let vertex_layout = wgpu::VertexBufferLayout {
            array_stride: 32,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                attribute(0, 0, wgpu::VertexFormat::Float32x3),
                attribute(12, 1, wgpu::VertexFormat::Float32x3),
                attribute(24, 2, wgpu::VertexFormat::Float32x2),
            ],
        };
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[vertex_layout],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            },
            fragment: None,
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState { constant: 2, slope_scale: 2.0, clamp: 0.0 },
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Creates a sampler for temporal history / neighborhood sampling.
    #[napi]
    pub fn create_sampler(&self, filter: Option<String>, address: Option<String>) -> WgpuSampler {
        let filter_mode = match filter.as_deref() {
            Some("nearest") => wgpu::FilterMode::Nearest,
            _ => wgpu::FilterMode::Linear,
        };
        let address_mode = match address.as_deref() {
            Some("repeat") => wgpu::AddressMode::Repeat,
            Some("mirror-repeat") => wgpu::AddressMode::MirrorRepeat,
            _ => wgpu::AddressMode::ClampToEdge,
        };

        let sampler = self.device.create_sampler(&wgpu::SamplerDescriptor {
            label: None,
            address_mode_u: address_mode,
            address_mode_v: address_mode,
            address_mode_w: address_mode,
            mag_filter: filter_mode,
            min_filter: filter_mode,
            mipmap_filter: filter_mode,
            ..Default::default()
        });

        WgpuSampler {
            sampler: Arc::new(sampler),
        }
    }

    /// Creates the temporal-resolve pipeline. Bindings:
    /// 0 = current color, 1 = history color, 2 = depth, 3 = sampler, 4 = params uniform.
    #[napi]
    pub fn create_taa_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let float_texture = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };

        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                float_texture(0),
                float_texture(1),
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Binds current color, history color, depth, sampler and params to a TAA pipeline.
    #[napi]
    pub fn create_taa_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        current: &WgpuTextureView,
        history: &WgpuTextureView,
        depth: &WgpuTextureView,
        sampler: &WgpuSampler,
        params: &WgpuBuffer,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&current.view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&history.view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&depth.view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::Sampler(&sampler.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: params.buffer.as_entire_binding(),
                },
            ],
        });

        Ok(WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        })
    }

    /// Creates a mesh pipeline that writes color and screen-space velocity.
    /// Fragment shader must declare @location(0) color and @location(1) velocity.
    #[napi]
    pub fn create_velocity_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        color_format: String,
        velocity_format: String,
    ) -> WgpuRenderPipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: true },
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let vertex_layout = wgpu::VertexBufferLayout {
            array_stride: 24,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
            ],
        };

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[vertex_layout],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[
                    Some(wgpu::ColorTargetState {
                        format: parse_texture_format(&color_format),
                        blend: Some(wgpu::BlendState::REPLACE),
                        write_mask: wgpu::ColorWrites::ALL,
                    }),
                    Some(wgpu::ColorTargetState {
                        format: parse_texture_format(&velocity_format),
                        blend: Some(wgpu::BlendState::REPLACE),
                        write_mask: wgpu::ColorWrites::ALL,
                    }),
                ],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState {
                cull_mode: Some(wgpu::Face::Back),
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth24Plus,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    /// Temporal resolve pipeline with an explicit velocity texture at binding 5.
    #[napi]
    pub fn create_taa_velocity_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let float_texture = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };

        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                float_texture(0),
                float_texture(1),
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                float_texture(5),
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    #[napi]
    pub fn create_taa_velocity_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        current: &WgpuTextureView,
        history: &WgpuTextureView,
        depth: &WgpuTextureView,
        velocity: &WgpuTextureView,
        sampler: &WgpuSampler,
        params: &WgpuBuffer,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&current.view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&history.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&depth.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
                wgpu::BindGroupEntry { binding: 4, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&velocity.view) },
            ],
        });

        Ok(WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        })
    }

    /// Temporal resolve with variance clipping and previous-depth disocclusion.
    /// Bindings: 0 current, 1 history, 2 depth, 3 previous depth,
    /// 4 velocity, 5 sampler, 6 params uniform.
    #[napi]
    pub fn create_taa_stable_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let float_texture = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let depth_texture = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Depth,
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };

        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                float_texture(0),
                float_texture(1),
                depth_texture(2),
                depth_texture(3),
                float_texture(4),
                wgpu::BindGroupLayoutEntry {
                    binding: 5,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 6,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bind_group_layout)),
        }
    }

    #[napi]
    pub fn create_taa_stable_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        current: &WgpuTextureView,
        history: &WgpuTextureView,
        depth: &WgpuTextureView,
        previous_depth: &WgpuTextureView,
        velocity: &WgpuTextureView,
        sampler: &WgpuSampler,
        params: &WgpuBuffer,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&current.view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&history.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&depth.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&previous_depth.view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&velocity.view) },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
                wgpu::BindGroupEntry { binding: 6, resource: params.buffer.as_entire_binding() },
            ],
        });

        Ok(WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        })
    }

    #[napi]
    pub fn create_storage_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        buffer: &WgpuBuffer,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.buffer.as_entire_binding(),
            }],
        });

        Ok(WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        })
    }

    #[napi]
    pub fn create_command_encoder(&self) -> WgpuCommandEncoder {
        let encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: None,
        });
        WgpuCommandEncoder {
            encoder: Arc::new(Mutex::new(Some(encoder))),
        }
    }

    #[napi]
    pub fn create_hiz_texture(&self, width: u32, height: u32) -> WgpuTexture {
        let texture = self.device.create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::R32Float,
            usage: wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        WgpuTexture {
            texture: Arc::new(texture),
            width,
            height,
        }
    }

    #[napi]
    pub fn write_hiz_texture(&self, texture: &WgpuTexture, data: Buffer) {
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(texture.width * 4),
                rows_per_image: Some(texture.height),
            },
            wgpu::Extent3d {
                width: texture.width,
                height: texture.height,
                depth_or_array_layers: 1,
            },
        );
    }

    /// Upload RGBA8 data to a texture (full mip 0).
    #[napi]
    pub fn write_texture(&self, texture: &WgpuTexture, data: Buffer) {
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(texture.width * 4),
                rows_per_image: Some(texture.height),
            },
            wgpu::Extent3d {
                width: texture.width,
                height: texture.height,
                depth_or_array_layers: 1,
            },
        );
    }

    #[napi]
    pub fn create_hiz_cull_pipeline(&self, shader: &WgpuShaderModule, entry_point: String) -> WgpuComputePipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: false },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&layout),
            module: &shader.module,
            entry_point: Some(&entry_point),
            compilation_options: Default::default(),
            cache: None,
        });

        WgpuComputePipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Arc::new(bind_group_layout),
        }
    }

    #[napi]
    pub fn create_hiz_cull_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        input_buffer: &WgpuBuffer,
        output_buffer: &WgpuBuffer,
        indirect_buffer: &WgpuBuffer,
        hiz_view: &WgpuTextureView,
    ) -> WgpuBindGroup {
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: input_buffer.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: output_buffer.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: indirect_buffer.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&hiz_view.view) },
            ],
        });
        WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        }
    }

    #[napi]
    pub fn create_lod_cull_pipeline(&self, shader: &WgpuShaderModule, entry_point: String) -> WgpuComputePipeline {
        let mut entries = Vec::new();
        // 0: input SceneData, 1..3: out_lod0..2, 4..6: indirect0..2
        entries.push(wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::COMPUTE,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Storage { read_only: true },
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        });
        for b in 1..=6 {
            entries.push(wgpu::BindGroupLayoutEntry {
                binding: b,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: false },
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            });
        }

        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &entries,
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&layout),
            module: &shader.module,
            entry_point: Some(&entry_point),
            compilation_options: Default::default(),
            cache: None,
        });

        WgpuComputePipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Arc::new(bind_group_layout),
        }
    }

    #[napi]
    pub fn create_lod_cull_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        input_buffer: &WgpuBuffer,
        out0: &WgpuBuffer,
        out1: &WgpuBuffer,
        out2: &WgpuBuffer,
        ind0: &WgpuBuffer,
        ind1: &WgpuBuffer,
        ind2: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: input_buffer.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: out0.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: out1.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: out2.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: ind0.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: ind1.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 6, resource: ind2.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        }
    }

    /// Combined GPU-driven meshlet cull pipeline: frustum + normal cone + Hi-Z
    /// occlusion + LOD classification + material buckets in one compute pass.
    /// Bindings: 0 input, 1..3 visible LOD lists, 4..6 indirect args,
    /// 7 Hi-Z texture, 8 params uniform.
    #[napi]
    pub fn create_meshlet_cull_pipeline(&self, shader: &WgpuShaderModule, entry_point: String) -> WgpuComputePipeline {
        let mut entries = Vec::new();
        entries.push(wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::COMPUTE,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Storage { read_only: true },
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        });
        for b in 1..=6 {
            entries.push(wgpu::BindGroupLayoutEntry {
                binding: b,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: false },
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            });
        }
        entries.push(wgpu::BindGroupLayoutEntry {
            binding: 7,
            visibility: wgpu::ShaderStages::COMPUTE,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: false },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        });
        entries.push(wgpu::BindGroupLayoutEntry {
            binding: 8,
            visibility: wgpu::ShaderStages::COMPUTE,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        });

        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &entries,
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&layout),
            module: &shader.module,
            entry_point: Some(&entry_point),
            compilation_options: Default::default(),
            cache: None,
        });

        WgpuComputePipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Arc::new(bind_group_layout),
        }
    }

    #[napi]
    pub fn create_meshlet_cull_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        input_buffer: &WgpuBuffer,
        out0: &WgpuBuffer,
        out1: &WgpuBuffer,
        out2: &WgpuBuffer,
        ind0: &WgpuBuffer,
        ind1: &WgpuBuffer,
        ind2: &WgpuBuffer,
        hiz_view: &WgpuTextureView,
        params: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: input_buffer.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: out0.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: out1.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: out2.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: ind0.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: ind1.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 6, resource: ind2.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 7, resource: wgpu::BindingResource::TextureView(&hiz_view.view) },
                wgpu::BindGroupEntry { binding: 8, resource: params.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        }
    }

    #[napi]
    pub fn render_csm_timed(
        &self,
        shadow_color_view: &WgpuTextureView,
        csm0_depth: &WgpuTextureView,
        csm1_depth: &WgpuTextureView,
        csm2_depth: &WgpuTextureView,
        main_color_view: &WgpuTextureView,
        main_depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vb: &WgpuBuffer,
        ib: &WgpuBuffer,
        ind0: &WgpuBuffer,
        ind1: &WgpuBuffer,
        ind2: &WgpuBuffer,
        ind_main: &WgpuBuffer,
        query_set: &WgpuQuerySet,
        resolve_buffer: &WgpuBuffer,
        read_buffer: &WgpuBuffer,
    ) -> Result<()> {
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: None,
        });

        let cascades = [
            (csm0_depth, ind0, true, false),
            (csm1_depth, ind1, false, false),
            (csm2_depth, ind2, false, false),
        ];

        for (i, (depth_v, ind_b, is_first, _)) in cascades.iter().enumerate() {
            let tw = if *is_first {
                Some(wgpu::RenderPassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: Some(0),
                    end_of_pass_write_index: None,
                })
            } else {
                None
            };
            let _ = i;
            let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &shadow_color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Discard,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &depth_v.view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: tw,
                occlusion_query_set: None,
            });
            rpass.set_pipeline(&pipeline.pipeline);
            rpass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb.buffer.slice(..));
            rpass.set_index_buffer(ib.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind_b.buffer, 0);
        }

        {
            let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &main_color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.05, g: 0.06, b: 0.1, a: 1.0 }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &main_depth_view.view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: None,
                    end_of_pass_write_index: Some(1),
                }),
                occlusion_query_set: None,
            });
            rpass.set_pipeline(&pipeline.pipeline);
            rpass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb.buffer.slice(..));
            rpass.set_index_buffer(ib.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind_main.buffer, 0);
        }

        encoder.resolve_query_set(&query_set.query_set, 0..2, &resolve_buffer.buffer, 0);
        encoder.copy_buffer_to_buffer(&resolve_buffer.buffer, 0, &read_buffer.buffer, 0, 16);
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }

    #[napi]
    pub fn render_lod_indirect_timed(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        cull_pipeline: &WgpuComputePipeline,
        cull_bind_group: &WgpuBindGroup,
        render_pipeline: &WgpuRenderPipeline,
        rbg0: &WgpuBindGroup,
        rbg1: &WgpuBindGroup,
        rbg2: &WgpuBindGroup,
        vb0: &WgpuBuffer,
        ib0: &WgpuBuffer,
        ind0: &WgpuBuffer,
        vb1: &WgpuBuffer,
        ib1: &WgpuBuffer,
        ind1: &WgpuBuffer,
        vb2: &WgpuBuffer,
        ib2: &WgpuBuffer,
        ind2: &WgpuBuffer,
        workgroup_count: u32,
        query_set: &WgpuQuerySet,
        resolve_buffer: &WgpuBuffer,
        read_buffer: &WgpuBuffer,
    ) -> Result<()> {
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: None,
        });

        {
            let mut cpass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: None,
                timestamp_writes: None,
            });
            cpass.set_pipeline(&cull_pipeline.pipeline);
            cpass.set_bind_group(0, cull_bind_group.bind_group.as_ref(), &[]);
            cpass.dispatch_workgroups(workgroup_count, 1, 1);
        }

        {
            let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: 0.05,
                            g: 0.06,
                            b: 0.1,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &depth_view.view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: Some(0),
                    end_of_pass_write_index: Some(1),
                }),
                occlusion_query_set: None,
            });

            rpass.set_pipeline(&render_pipeline.pipeline);

            rpass.set_bind_group(0, rbg0.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb0.buffer.slice(..));
            rpass.set_index_buffer(ib0.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind0.buffer, 0);

            rpass.set_bind_group(0, rbg1.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb1.buffer.slice(..));
            rpass.set_index_buffer(ib1.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind1.buffer, 0);

            rpass.set_bind_group(0, rbg2.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb2.buffer.slice(..));
            rpass.set_index_buffer(ib2.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind2.buffer, 0);
        }

        encoder.resolve_query_set(&query_set.query_set, 0..2, &resolve_buffer.buffer, 0);
        encoder.copy_buffer_to_buffer(&resolve_buffer.buffer, 0, &read_buffer.buffer, 0, 16);
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }

    /// Same as render_lod_indirect_timed but times the cull and draw stages
    /// separately: queries 0/1 = compute cull, 2/3 = indirect render pass.
    #[napi]
    pub fn render_lod_indirect_timed_stages(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        cull_pipeline: &WgpuComputePipeline,
        cull_bind_group: &WgpuBindGroup,
        render_pipeline: &WgpuRenderPipeline,
        rbg0: &WgpuBindGroup,
        rbg1: &WgpuBindGroup,
        rbg2: &WgpuBindGroup,
        vb0: &WgpuBuffer,
        ib0: &WgpuBuffer,
        ind0: &WgpuBuffer,
        vb1: &WgpuBuffer,
        ib1: &WgpuBuffer,
        ind1: &WgpuBuffer,
        vb2: &WgpuBuffer,
        ib2: &WgpuBuffer,
        ind2: &WgpuBuffer,
        workgroup_count: u32,
        query_set: &WgpuQuerySet,
        resolve_buffer: &WgpuBuffer,
        read_buffer: &WgpuBuffer,
    ) -> Result<()> {
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: None,
        });

        {
            let mut cpass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: None,
                timestamp_writes: Some(wgpu::ComputePassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: Some(0),
                    end_of_pass_write_index: Some(1),
                }),
            });
            cpass.set_pipeline(&cull_pipeline.pipeline);
            cpass.set_bind_group(0, cull_bind_group.bind_group.as_ref(), &[]);
            cpass.dispatch_workgroups(workgroup_count, 1, 1);
        }

        {
            let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.05, g: 0.06, b: 0.1, a: 1.0 }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &depth_view.view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: Some(2),
                    end_of_pass_write_index: Some(3),
                }),
                occlusion_query_set: None,
            });

            rpass.set_pipeline(&render_pipeline.pipeline);
            rpass.set_bind_group(0, rbg0.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb0.buffer.slice(..));
            rpass.set_index_buffer(ib0.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind0.buffer, 0);

            rpass.set_bind_group(0, rbg1.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb1.buffer.slice(..));
            rpass.set_index_buffer(ib1.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind1.buffer, 0);

            rpass.set_bind_group(0, rbg2.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vb2.buffer.slice(..));
            rpass.set_index_buffer(ib2.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&ind2.buffer, 0);
        }

        encoder.resolve_query_set(&query_set.query_set, 0..4, &resolve_buffer.buffer, 0);
        encoder.copy_buffer_to_buffer(&resolve_buffer.buffer, 0, &read_buffer.buffer, 0, 32);
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }

    #[napi]
    pub fn create_cull_pipeline(&self, shader: &WgpuShaderModule, entry_point: String) -> WgpuComputePipeline {
        let bind_group_layout = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                // 0: input SceneData (viewProj + frustum planes + instances)
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                // 1: output visible instances
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                // 2: indirect draw args (u32 x 5: index_count, instance_count, first_index, base_vertex, first_instance)
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });

        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&layout),
            module: &shader.module,
            entry_point: Some(&entry_point),
            compilation_options: Default::default(),
            cache: None,
        });

        WgpuComputePipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Arc::new(bind_group_layout),
        }
    }

    #[napi]
    pub fn create_cull_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        input_buffer: &WgpuBuffer,
        output_buffer: &WgpuBuffer,
        indirect_buffer: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: input_buffer.buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: output_buffer.buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: indirect_buffer.buffer.as_entire_binding(),
                },
            ],
        });
        WgpuBindGroup {
            bind_group: Arc::new(bind_group),
        }
    }

    #[napi]
    pub fn render_culled_indirect_timed(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        cull_pipeline: &WgpuComputePipeline,
        cull_bind_group: &WgpuBindGroup,
        render_pipeline: &WgpuRenderPipeline,
        render_bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        indirect_buffer: &WgpuBuffer,
        workgroup_count: u32,
        query_set: &WgpuQuerySet,
        resolve_buffer: &WgpuBuffer,
        read_buffer: &WgpuBuffer,
    ) -> Result<()> {
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: None,
        });

        {
            let mut cpass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: None,
                timestamp_writes: None,
            });
            cpass.set_pipeline(&cull_pipeline.pipeline);
            cpass.set_bind_group(0, cull_bind_group.bind_group.as_ref(), &[]);
            cpass.dispatch_workgroups(workgroup_count, 1, 1);
        }

        {
            let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: 0.05,
                            g: 0.06,
                            b: 0.1,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &depth_view.view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: Some(0),
                    end_of_pass_write_index: Some(1),
                }),
                occlusion_query_set: None,
            });

            rpass.set_pipeline(&render_pipeline.pipeline);
            rpass.set_bind_group(0, render_bind_group.bind_group.as_ref(), &[]);
            rpass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
            rpass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
            rpass.draw_indexed_indirect(&indirect_buffer.buffer, 0);
        }

        encoder.resolve_query_set(&query_set.query_set, 0..2, &resolve_buffer.buffer, 0);
        encoder.copy_buffer_to_buffer(&resolve_buffer.buffer, 0, &read_buffer.buffer, 0, 16);
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }

    #[napi]
    pub fn write_buffer(&self, buffer: &WgpuBuffer, offset: u32, data: Buffer) {
        self.queue.write_buffer(&buffer.buffer, offset as u64, &data);
    }

    #[napi]
    pub fn render_batched_timed(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        instance_count: u32,
        draw_count: u32,
        query_set: &WgpuQuerySet,
        resolve_buffer: &WgpuBuffer,
        read_buffer: &WgpuBuffer,
    ) -> Result<()> {
        let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: None,
        });

        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: 0.05,
                            g: 0.06,
                            b: 0.1,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &depth_view.view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                    query_set: &query_set.query_set,
                    beginning_of_pass_write_index: Some(0),
                    end_of_pass_write_index: Some(1),
                }),
                occlusion_query_set: None,
            });

            pass.set_pipeline(&pipeline.pipeline);
            pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
            pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
            pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
            for _ in 0..draw_count {
                pass.draw_indexed(0..index_count, 0, 0..instance_count);
            }
        }

        encoder.resolve_query_set(&query_set.query_set, 0..2, &resolve_buffer.buffer, 0);
        encoder.copy_buffer_to_buffer(&resolve_buffer.buffer, 0, &read_buffer.buffer, 0, 16);
        self.queue.submit(Some(encoder.finish()));
        Ok(())
    }

    #[napi]
    pub fn submit(&self, command_buffer: &WgpuCommandBuffer) -> Result<()> {
        let mut guard = command_buffer.cmd.lock().unwrap();
        let cmd = guard
            .take()
            .ok_or_else(|| Error::from_reason("CommandBuffer already submitted"))?;
        self.queue.submit(Some(cmd));
        Ok(())
    }

    #[napi]
    pub fn read_buffer(&self, buffer: &WgpuBuffer) -> Result<Buffer> {
        let slice = buffer.buffer.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device.poll(wgpu::Maintain::Wait);
        rx.recv()
            .map_err(|e| Error::from_reason(format!("Channel error: {e}")))?
            .map_err(|e| Error::from_reason(format!("Buffer map error: {e:?}")))?;

        let data = slice.get_mapped_range();
        let bytes = data.to_vec();
        drop(data);
        buffer.buffer.unmap();
        Ok(bytes.into())
    }

    #[napi]
    pub fn get_timestamp_period(&self) -> f64 {
        self.timestamp_period as f64
    }

    #[napi]
    pub fn create_timestamp_query_set(&self, count: u32) -> WgpuQuerySet {
        let query_set = self.device.create_query_set(&wgpu::QuerySetDescriptor {
            label: None,
            ty: wgpu::QueryType::Timestamp,
            count,
        });
        WgpuQuerySet {
            query_set: Arc::new(query_set),
        }
    }

    #[napi]
    pub fn poll(&self, maintain: Option<bool>) {
        let m = if maintain.unwrap_or(true) {
            wgpu::Maintain::Wait
        } else {
            wgpu::Maintain::Poll
        };
        self.device.poll(m);
    }
}

#[napi]
pub struct WgpuBuffer {
    buffer: Arc<wgpu::Buffer>,
}

#[napi]
pub struct WgpuTexture {
    texture: Arc<wgpu::Texture>,
    width: u32,
    height: u32,
}

#[napi]
impl WgpuTexture {
    #[napi]
    pub fn create_view(&self) -> WgpuTextureView {
        let view = self.texture.create_view(&wgpu::TextureViewDescriptor::default());
        WgpuTextureView {
            view: Arc::new(view),
        }
    }
}

#[napi]
pub struct WgpuTextureView {
    view: Arc<wgpu::TextureView>,
}

#[napi]
impl WgpuDevice {
    /// GBuffer MRT pipeline: 3 color targets (RGBA16F normal+rough, RGBA8 albedo+metal, RGBA16F emissive+ao) + Depth24Plus.
    /// Vertex: pos3, normal3, uv2 (32-byte stride). Bindings: 0=uniform, 1=baseColor, 2=sampler, 3=normal, 4=mr.
    #[napi]
    pub fn create_gbuffer_pipeline(&self, shader: &WgpuShaderModule, vertex_entry: String, fragment_entry: String) -> WgpuRenderPipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: None, entries: &[
            wgpu::BindGroupLayoutEntry { binding:0, visibility: wgpu::ShaderStages::VERTEX|wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset:false, min_binding_size:None }, count:None },
            wgpu::BindGroupLayoutEntry { binding:1, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable:true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:2, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count:None },
            wgpu::BindGroupLayoutEntry { binding:3, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable:true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:4, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable:true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
        ]});
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label:None, bind_group_layouts:&[&bgl], push_constant_ranges:&[] });
        let attrs = [wgpu::VertexAttribute{format:wgpu::VertexFormat::Float32x3,offset:0,shader_location:0}, wgpu::VertexAttribute{format:wgpu::VertexFormat::Float32x3,offset:12,shader_location:1}, wgpu::VertexAttribute{format:wgpu::VertexFormat::Float32x2,offset:24,shader_location:2}];
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label:None, layout:Some(&layout),
            vertex: wgpu::VertexState { module:&shader.module, entry_point:Some(&vertex_entry), buffers:&[wgpu::VertexBufferLayout{ array_stride:32, step_mode:wgpu::VertexStepMode::Vertex, attributes:&attrs }], compilation_options:Default::default() },
            fragment: Some(wgpu::FragmentState { module:&shader.module, entry_point:Some(&fragment_entry), targets:&[
                Some(wgpu::ColorTargetState{ format:wgpu::TextureFormat::Rgba16Float, blend:None, write_mask:wgpu::ColorWrites::ALL }),
                Some(wgpu::ColorTargetState{ format:wgpu::TextureFormat::Rgba8Unorm, blend:None, write_mask:wgpu::ColorWrites::ALL }),
                Some(wgpu::ColorTargetState{ format:wgpu::TextureFormat::Rgba16Float, blend:None, write_mask:wgpu::ColorWrites::ALL }),
            ], compilation_options:Default::default() }),
            primitive: wgpu::PrimitiveState { topology:wgpu::PrimitiveTopology::TriangleList, cull_mode:None, ..Default::default() },
            depth_stencil: Some(wgpu::DepthStencilState { format:wgpu::TextureFormat::Depth24Plus, depth_write_enabled:true, depth_compare:wgpu::CompareFunction::Less, stencil:Default::default(), bias:Default::default() }),
            multisample: Default::default(), multiview:None, cache:None,
        });
        WgpuRenderPipeline { pipeline:Arc::new(pipeline), bind_group_layout:Some(Arc::new(bgl)) }
    }

    #[napi]
    pub fn create_gbuffer_bind_group(&self, pipeline:&WgpuRenderPipeline, params:&WgpuBuffer, base_color_view:&WgpuTextureView, tex_sampler:&WgpuSampler, normal_view:&WgpuTextureView, mr_view:&WgpuTextureView) -> Result<WgpuBindGroup> {
        let layout = pipeline.bind_group_layout.as_ref().ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label:None, layout, entries:&[
            wgpu::BindGroupEntry{binding:0, resource: params.buffer.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1, resource: wgpu::BindingResource::TextureView(&base_color_view.view)},
            wgpu::BindGroupEntry{binding:2, resource: wgpu::BindingResource::Sampler(&tex_sampler.sampler)},
            wgpu::BindGroupEntry{binding:3, resource: wgpu::BindingResource::TextureView(&normal_view.view)},
            wgpu::BindGroupEntry{binding:4, resource: wgpu::BindingResource::TextureView(&mr_view.view)},
        ]});
        Ok(WgpuBindGroup { bind_group: Arc::new(bg) })
    }

    /// Fullscreen SSR pipeline (RGBA16F output). Bindings: 0=uniform,1=gN,2=gA,3=gD(depth),4=scene,5=hiz,6=sampler
    #[napi]
    pub fn create_ssr_pipeline(&self, shader:&WgpuShaderModule, vertex_entry:String, fragment_entry:String) -> WgpuRenderPipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label:None, entries:&[
            wgpu::BindGroupLayoutEntry { binding:0, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer{ ty:wgpu::BufferBindingType::Uniform, has_dynamic_offset:false, min_binding_size:None }, count:None },
            wgpu::BindGroupLayoutEntry { binding:1, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Float{filterable:false}, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:2, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Float{filterable:false}, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:3, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Depth, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:4, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Float{filterable:true}, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:5, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Float{filterable:false}, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:6, visibility:wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count:None },
        ]});
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label:None, bind_group_layouts:&[&bgl], push_constant_ranges:&[] });
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label:None, layout:Some(&layout),
            vertex: wgpu::VertexState { module:&shader.module, entry_point:Some(&vertex_entry), buffers:&[], compilation_options:Default::default() },
            fragment: Some(wgpu::FragmentState { module:&shader.module, entry_point:Some(&fragment_entry), targets:&[Some(wgpu::ColorTargetState{ format:wgpu::TextureFormat::Rgba16Float, blend:Some(wgpu::BlendState::REPLACE), write_mask:wgpu::ColorWrites::ALL })], compilation_options:Default::default() }),
            primitive: wgpu::PrimitiveState::default(), depth_stencil:None, multisample:Default::default(), multiview:None, cache:None,
        });
        WgpuRenderPipeline { pipeline:Arc::new(pipeline), bind_group_layout:Some(Arc::new(bgl)) }
    }

    #[napi]
    pub fn create_ssr_bind_group(&self, pipeline:&WgpuRenderPipeline, params:&WgpuBuffer, g_normal:&WgpuTextureView, g_albedo:&WgpuTextureView, g_depth:&WgpuTextureView, scene:&WgpuTextureView, hiz:&WgpuTextureView, samp:&WgpuSampler) -> Result<WgpuBindGroup> {
        let layout = pipeline.bind_group_layout.as_ref().ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label:None, layout, entries:&[
            wgpu::BindGroupEntry{binding:0, resource: params.buffer.as_entire_binding()},
            wgpu::BindGroupEntry{binding:1, resource: wgpu::BindingResource::TextureView(&g_normal.view)},
            wgpu::BindGroupEntry{binding:2, resource: wgpu::BindingResource::TextureView(&g_albedo.view)},
            wgpu::BindGroupEntry{binding:3, resource: wgpu::BindingResource::TextureView(&g_depth.view)},
            wgpu::BindGroupEntry{binding:4, resource: wgpu::BindingResource::TextureView(&scene.view)},
            wgpu::BindGroupEntry{binding:5, resource: wgpu::BindingResource::TextureView(&hiz.view)},
            wgpu::BindGroupEntry{binding:6, resource: wgpu::BindingResource::Sampler(&samp.sampler)},
        ]});
        Ok(WgpuBindGroup { bind_group: Arc::new(bg) })
    }

    #[napi]
    pub fn create_hiz_compute_pipeline(&self, shader:&WgpuShaderModule, entry:String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label:None, entries:&[
            wgpu::BindGroupLayoutEntry { binding:0, visibility:wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Float{filterable:false}, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:1, visibility:wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::StorageTexture{ access:wgpu::StorageTextureAccess::WriteOnly, format:wgpu::TextureFormat::R32Float, view_dimension:wgpu::TextureViewDimension::D2 }, count:None },
        ]});
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label:None, bind_group_layouts:&[&bgl], push_constant_ranges:&[] });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label:None, layout:Some(&layout), module:&shader.module, entry_point:Some(&entry), compilation_options:Default::default(), cache:None });
        WgpuComputePipeline { pipeline:Arc::new(pipeline), bind_group_layout:Arc::new(bgl) }
    }

    #[napi]
    pub fn create_hiz_bind_group(&self, pipeline:&WgpuComputePipeline, src:&WgpuTextureView, dst:&WgpuTextureView) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label:None, layout:&pipeline.bind_group_layout, entries:&[
            wgpu::BindGroupEntry{binding:0, resource: wgpu::BindingResource::TextureView(&src.view)},
            wgpu::BindGroupEntry{binding:1, resource: wgpu::BindingResource::TextureView(&dst.view)},
        ]});
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_depth_to_hiz_pipeline(&self, shader:&WgpuShaderModule, entry:String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label:None, entries:&[
            wgpu::BindGroupLayoutEntry { binding:0, visibility:wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture{ sample_type:wgpu::TextureSampleType::Depth, view_dimension:wgpu::TextureViewDimension::D2, multisampled:false }, count:None },
            wgpu::BindGroupLayoutEntry { binding:1, visibility:wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::StorageTexture{ access:wgpu::StorageTextureAccess::WriteOnly, format:wgpu::TextureFormat::R32Float, view_dimension:wgpu::TextureViewDimension::D2 }, count:None },
        ]});
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label:None, bind_group_layouts:&[&bgl], push_constant_ranges:&[] });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label:None, layout:Some(&layout), module:&shader.module, entry_point:Some(&entry), compilation_options:Default::default(), cache:None });
        WgpuComputePipeline { pipeline:Arc::new(pipeline), bind_group_layout:Arc::new(bgl) }
    }

    #[napi]
    pub fn create_depth_to_hiz_bind_group(&self, pipeline:&WgpuComputePipeline, depth:&WgpuTextureView, dst:&WgpuTextureView) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor { label:None, layout:&pipeline.bind_group_layout, entries:&[
            wgpu::BindGroupEntry{binding:0, resource: wgpu::BindingResource::TextureView(&depth.view)},
            wgpu::BindGroupEntry{binding:1, resource: wgpu::BindingResource::TextureView(&dst.view)},
        ]});
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_auto_exposure_histogram_pipeline(&self, shader: &WgpuShaderModule, entry: String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: false },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bgl],
            push_constant_ranges: &[],
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&layout),
            module: &shader.module,
            entry_point: Some(&entry),
            compilation_options: Default::default(),
            cache: None,
        });
        WgpuComputePipeline { pipeline: Arc::new(pipeline), bind_group_layout: Arc::new(bgl) }
    }

    #[napi]
    pub fn create_auto_exposure_histogram_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        params: &WgpuBuffer,
        hdr_view: &WgpuTextureView,
        histogram: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&hdr_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: histogram.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_auto_exposure_adapt_pipeline(&self, shader: &WgpuShaderModule, entry: String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bgl],
            push_constant_ranges: &[],
        });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: None,
            layout: Some(&layout),
            module: &shader.module,
            entry_point: Some(&entry),
            compilation_options: Default::default(),
            cache: None,
        });
        WgpuComputePipeline { pipeline: Arc::new(pipeline), bind_group_layout: Arc::new(bgl) }
    }

    #[napi]
    pub fn create_auto_exposure_adapt_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        params: &WgpuBuffer,
        histogram: &WgpuBuffer,
        exposure: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: histogram.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: exposure.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_post_process_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 5,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bgl],
            push_constant_ranges: &[],
        });
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bgl)),
        }
    }

    #[napi]
    pub fn create_post_process_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        params: &WgpuBuffer,
        hdr_view: &WgpuTextureView,
        aux_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        exposure: &WgpuBuffer,
        sampler: &WgpuSampler,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&hdr_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&aux_view.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&depth_view.view) },
                wgpu::BindGroupEntry { binding: 4, resource: exposure.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
            ],
        });
        Ok(WgpuBindGroup { bind_group: Arc::new(bg) })
    }

    #[napi]
    pub fn create_tsr_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 5,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 6,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[&bgl],
            push_constant_ranges: &[],
        });
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &shader.module,
                entry_point: Some(&vertex_entry),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState {
                    format: parse_texture_format(&target_format),
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        WgpuRenderPipeline {
            pipeline: Arc::new(pipeline),
            bind_group_layout: Some(Arc::new(bgl)),
        }
    }

    #[napi]
    pub fn create_tsr_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        params: &WgpuBuffer,
        current_view: &WgpuTextureView,
        history_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        prev_depth_view: &WgpuTextureView,
        velocity_view: &WgpuTextureView,
        sampler: &WgpuSampler,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline
            .bind_group_layout
            .as_ref()
            .ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&current_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&history_view.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&depth_view.view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&prev_depth_view.view) },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&velocity_view.view) },
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
            ],
        });
        Ok(WgpuBindGroup { bind_group: Arc::new(bg) })
    }

    // --- Step 3: Lumen-lite (Surface/Radiance Cache, Propagate, Hybrid Gather) ---

    #[napi]
    pub fn create_lumen_inject_pipeline(&self, shader: &WgpuShaderModule, entry: String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 3, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 4, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: false }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 5, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Depth, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 6, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[&bgl], push_constant_ranges: &[] });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: None, layout: Some(&layout), module: &shader.module, entry_point: Some(&entry), compilation_options: Default::default(), cache: None });
        WgpuComputePipeline { pipeline: Arc::new(pipeline), bind_group_layout: Arc::new(bgl) }
    }

    #[napi]
    pub fn create_lumen_inject_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        params: &WgpuBuffer,
        hdr_view: &WgpuTextureView,
        emissive_view: &WgpuTextureView,
        albedo_view: &WgpuTextureView,
        normal_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        radiance_cache: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&hdr_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&emissive_view.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&albedo_view.view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&normal_view.view) },
                wgpu::BindGroupEntry { binding: 5, resource: wgpu::BindingResource::TextureView(&depth_view.view) },
                wgpu::BindGroupEntry { binding: 6, resource: radiance_cache.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_lumen_propagate_pipeline(&self, shader: &WgpuShaderModule, entry: String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[&bgl], push_constant_ranges: &[] });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: None, layout: Some(&layout), module: &shader.module, entry_point: Some(&entry), compilation_options: Default::default(), cache: None });
        WgpuComputePipeline { pipeline: Arc::new(pipeline), bind_group_layout: Arc::new(bgl) }
    }

    #[napi]
    pub fn create_lumen_propagate_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        params: &WgpuBuffer,
        cache_src: &WgpuBuffer,
        cache_dst: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: cache_src.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: cache_dst.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_lumen_gather_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 3, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 4, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Depth, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 5, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 6, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[&bgl], push_constant_ranges: &[] });
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState { module: &shader.module, entry_point: Some(&vertex_entry), buffers: &[], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState { format: parse_texture_format(&target_format), blend: Some(wgpu::BlendState::REPLACE), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        WgpuRenderPipeline { pipeline: Arc::new(pipeline), bind_group_layout: Some(Arc::new(bgl)) }
    }

    #[napi]
    pub fn create_lumen_gather_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        params: &WgpuBuffer,
        hdr_view: &WgpuTextureView,
        normal_view: &WgpuTextureView,
        albedo_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        radiance_cache: &WgpuBuffer,
        sampler: &WgpuSampler,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline.bind_group_layout.as_ref().ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&hdr_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&normal_view.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&albedo_view.view) },
                wgpu::BindGroupEntry { binding: 4, resource: wgpu::BindingResource::TextureView(&depth_view.view) },
                wgpu::BindGroupEntry { binding: 5, resource: radiance_cache.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
            ],
        });
        Ok(WgpuBindGroup { bind_group: Arc::new(bg) })
    }

    // --- Step 4 & 5: VSM, MegaLights, Hardware/Software BVH Ray Tracing & PathTracer ---

    #[napi]
    pub fn has_hardware_ray_tracing(&self) -> bool {
        self.device.features().contains(wgpu::Features::EXPERIMENTAL_RAY_QUERY)
    }

    #[napi]
    pub fn create_vsm_mark_pipeline(&self, shader: &WgpuShaderModule, entry: String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Depth, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 3, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[&bgl], push_constant_ranges: &[] });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: None, layout: Some(&layout), module: &shader.module, entry_point: Some(&entry), compilation_options: Default::default(), cache: None });
        WgpuComputePipeline { pipeline: Arc::new(pipeline), bind_group_layout: Arc::new(bgl) }
    }

    #[napi]
    pub fn create_vsm_mark_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        params: &WgpuBuffer,
        depth_view: &WgpuTextureView,
        page_table: &WgpuBuffer,
        stats_buf: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&depth_view.view) },
                wgpu::BindGroupEntry { binding: 2, resource: page_table.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: stats_buf.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_storage_compute_pipeline(&self, shader: &WgpuShaderModule, entry: String) -> WgpuComputePipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 3, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 4, visibility: wgpu::ShaderStages::COMPUTE, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[&bgl], push_constant_ranges: &[] });
        let pipeline = self.device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor { label: None, layout: Some(&layout), module: &shader.module, entry_point: Some(&entry), compilation_options: Default::default(), cache: None });
        WgpuComputePipeline { pipeline: Arc::new(pipeline), bind_group_layout: Arc::new(bgl) }
    }

    #[napi]
    pub fn create_storage_compute_bind_group(
        &self,
        pipeline: &WgpuComputePipeline,
        params: &WgpuBuffer,
        in_a: &WgpuBuffer,
        in_b: &WgpuBuffer,
        out_a: &WgpuBuffer,
        out_b: &WgpuBuffer,
    ) -> WgpuBindGroup {
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &pipeline.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: in_a.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: in_b.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: out_a.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: out_b.buffer.as_entire_binding() },
            ],
        });
        WgpuBindGroup { bind_group: Arc::new(bg) }
    }

    #[napi]
    pub fn create_deferred_fx_pipeline(
        &self,
        shader: &WgpuShaderModule,
        vertex_entry: String,
        fragment_entry: String,
        target_format: String,
    ) -> WgpuRenderPipeline {
        let bgl = self.device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: None,
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 2, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Float { filterable: true }, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 3, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Texture { sample_type: wgpu::TextureSampleType::Depth, view_dimension: wgpu::TextureViewDimension::D2, multisampled: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 4, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 5, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: true }, has_dynamic_offset: false, min_binding_size: None }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 6, visibility: wgpu::ShaderStages::FRAGMENT, ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering), count: None },
            ],
        });
        let layout = self.device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[&bgl], push_constant_ranges: &[] });
        let pipeline = self.device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: Some(&layout),
            vertex: wgpu::VertexState { module: &shader.module, entry_point: Some(&vertex_entry), buffers: &[], compilation_options: Default::default() },
            fragment: Some(wgpu::FragmentState {
                module: &shader.module,
                entry_point: Some(&fragment_entry),
                targets: &[Some(wgpu::ColorTargetState { format: parse_texture_format(&target_format), blend: Some(wgpu::BlendState::REPLACE), write_mask: wgpu::ColorWrites::ALL })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        WgpuRenderPipeline { pipeline: Arc::new(pipeline), bind_group_layout: Some(Arc::new(bgl)) }
    }

    #[napi]
    pub fn create_deferred_fx_bind_group(
        &self,
        pipeline: &WgpuRenderPipeline,
        params: &WgpuBuffer,
        tex_a: &WgpuTextureView,
        tex_b: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        buf_a: &WgpuBuffer,
        buf_b: &WgpuBuffer,
        sampler: &WgpuSampler,
    ) -> Result<WgpuBindGroup> {
        let layout = pipeline.bind_group_layout.as_ref().ok_or_else(|| Error::from_reason("Pipeline has no bind group layout"))?;
        let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: params.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&tex_a.view) },
                wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&tex_b.view) },
                wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::TextureView(&depth_view.view) },
                wgpu::BindGroupEntry { binding: 4, resource: buf_a.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 5, resource: buf_b.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 6, resource: wgpu::BindingResource::Sampler(&sampler.sampler) },
            ],
        });
        Ok(WgpuBindGroup { bind_group: Arc::new(bg) })
    }
}


#[napi]
pub struct WgpuShaderModule {
    module: Arc<wgpu::ShaderModule>,
}

#[napi]
pub struct WgpuRenderPipeline {
    pipeline: Arc<wgpu::RenderPipeline>,
    bind_group_layout: Option<Arc<wgpu::BindGroupLayout>>,
}

#[napi]
pub struct WgpuBindGroup {
    bind_group: Arc<wgpu::BindGroup>,
}

#[napi]
pub struct WgpuSampler {
    sampler: Arc<wgpu::Sampler>,
}



#[napi]
pub struct WgpuComputePipeline {
    pipeline: Arc<wgpu::ComputePipeline>,
    bind_group_layout: Arc<wgpu::BindGroupLayout>,
}

#[napi]
pub struct WgpuQuerySet {
    query_set: Arc<wgpu::QuerySet>,
}

#[napi]
pub struct WgpuCommandEncoder {
    encoder: Arc<Mutex<Option<wgpu::CommandEncoder>>>,
}

#[napi]
impl WgpuCommandEncoder {
    #[napi]
    pub fn render_clear_and_draw(
        &self,
        view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        vertex_count: u32,
        r: f64,
        g: f64,
        b: f64,
        a: f64,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view.view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color { r, g, b, a }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.draw(0..vertex_count, 0..1);
        Ok(())
    }

    #[napi]
    pub fn render_instanced_mesh(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        instance_count: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &color_view.view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: 0.05,
                        g: 0.06,
                        b: 0.1,
                        a: 1.0,
                    }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..instance_count);
        Ok(())
    }

    #[napi]
    pub fn render_instanced_mesh_timed(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        instance_count: u32,
        query_set: &WgpuQuerySet,
        begin_index: u32,
        end_index: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &color_view.view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: 0.05,
                        g: 0.06,
                        b: 0.1,
                        a: 1.0,
                    }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                query_set: &query_set.query_set,
                beginning_of_pass_write_index: Some(begin_index),
                end_of_pass_write_index: Some(end_index),
            }),
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..instance_count);
        Ok(())
    }

    /// Instanced draw writing both shaded color and screen-space velocity.
    #[napi]
    pub fn render_velocity_timed(
        &self,
        color_view: &WgpuTextureView,
        velocity_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        instance_count: u32,
        query_set: &WgpuQuerySet,
        begin_index: u32,
        end_index: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[
                Some(wgpu::RenderPassColorAttachment {
                    view: &color_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.05, g: 0.06, b: 0.1, a: 1.0 }),
                        store: wgpu::StoreOp::Store,
                    },
                }),
                Some(wgpu::RenderPassColorAttachment {
                    view: &velocity_view.view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                }),
            ],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                query_set: &query_set.query_set,
                beginning_of_pass_write_index: Some(begin_index),
                end_of_pass_write_index: Some(end_index),
            }),
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..instance_count);
        Ok(())
    }

    /// Renders the scene into a shadow depth map.
    #[napi]
    pub fn render_shadow(
        &self,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..1);
        Ok(())
    }

    /// Timed draw of a non-instanced lit-geometry mesh.
    #[napi]
    pub fn render_geometry_timed(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        query_set: &WgpuQuerySet,
        begin_index: u32,
        end_index: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &color_view.view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.55, g: 0.67, b: 0.82, a: 1.0 }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                query_set: &query_set.query_set,
                beginning_of_pass_write_index: Some(begin_index),
                end_of_pass_write_index: Some(end_index),
            }),
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..1);
        Ok(())
    }

    /// Draw indexed geometry with LoadOp::Load (for multi-draw passes). Clears if clear=true.
    #[napi]
    pub fn render_geometry(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        clear: bool,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let color_load = if clear { wgpu::LoadOp::Clear(wgpu::Color { r: 0.55, g: 0.67, b: 0.82, a: 1.0 }) } else { wgpu::LoadOp::Load };
        let depth_load = if clear { wgpu::LoadOp::Clear(1.0) } else { wgpu::LoadOp::Load };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &color_view.view,
                resolve_target: None,
                ops: wgpu::Operations { load: color_load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations { load: depth_load, store: wgpu::StoreOp::Store }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..1);
        Ok(())
    }

    /// Shadow pass draw with LoadOp::Load support for multi-draw.
    #[napi]
    pub fn render_shadow_draw(
        &self,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        vertex_buffer: &WgpuBuffer,
        index_buffer: &WgpuBuffer,
        index_count: u32,
        clear: bool,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let depth_load = if clear { wgpu::LoadOp::Clear(1.0) } else { wgpu::LoadOp::Load };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations { load: depth_load, store: wgpu::StoreOp::Store }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.set_vertex_buffer(0, vertex_buffer.buffer.slice(..));
        pass.set_index_buffer(index_buffer.buffer.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..index_count, 0, 0..1);
        Ok(())
    }

    /// Multi-draw geometry pass in a single render pass (same pipeline).
    #[napi]
    pub fn render_geometry_batch(
        &self,
        color_view: &WgpuTextureView,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_groups: Vec<&WgpuBindGroup>,
        vertex_buffers: Vec<&WgpuBuffer>,
        index_buffers: Vec<&WgpuBuffer>,
        index_counts: Vec<u32>,
        clear: bool,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let color_load = if clear { wgpu::LoadOp::Clear(wgpu::Color { r: 0.55, g: 0.67, b: 0.82, a: 1.0 }) } else { wgpu::LoadOp::Load };
        let depth_load = if clear { wgpu::LoadOp::Clear(1.0) } else { wgpu::LoadOp::Load };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &color_view.view,
                resolve_target: None,
                ops: wgpu::Operations { load: color_load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations { load: depth_load, store: wgpu::StoreOp::Store }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&pipeline.pipeline);
        let n = bind_groups.len().min(vertex_buffers.len()).min(index_buffers.len()).min(index_counts.len());
        for i in 0..n {
            pass.set_bind_group(0, bind_groups[i].bind_group.as_ref(), &[]);
            pass.set_vertex_buffer(0, vertex_buffers[i].buffer.slice(..));
            pass.set_index_buffer(index_buffers[i].buffer.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..index_counts[i], 0, 0..1);
        }
        Ok(())
    }

    /// Multi-draw shadow pass in a single render pass (same pipeline).
    #[napi]
    pub fn render_shadow_batch(
        &self,
        depth_view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_groups: Vec<&WgpuBindGroup>,
        vertex_buffers: Vec<&WgpuBuffer>,
        index_buffers: Vec<&WgpuBuffer>,
        index_counts: Vec<u32>,
        clear: bool,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let depth_load = if clear { wgpu::LoadOp::Clear(1.0) } else { wgpu::LoadOp::Load };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view.view,
                depth_ops: Some(wgpu::Operations { load: depth_load, store: wgpu::StoreOp::Store }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&pipeline.pipeline);
        let n = bind_groups.len().min(vertex_buffers.len()).min(index_buffers.len()).min(index_counts.len());
        for i in 0..n {
            pass.set_bind_group(0, bind_groups[i].bind_group.as_ref(), &[]);
            pass.set_vertex_buffer(0, vertex_buffers[i].buffer.slice(..));
            pass.set_index_buffer(index_buffers[i].buffer.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..index_counts[i], 0, 0..1);
        }
        Ok(())
    }

    /// Draws a fullscreen triangle with a uniform-only bind group.
    #[napi]
    pub fn render_fullscreen(
        &self,
        view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view.view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.draw(0..3, 0..1);
        Ok(())
    }

    /// Timed variant of `render_fullscreen`.
    #[napi]
    pub fn render_fullscreen_timed(
        &self,
        view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        query_set: &WgpuQuerySet,
        begin_index: u32,
        end_index: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: None,
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view.view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                query_set: &query_set.query_set,
                beginning_of_pass_write_index: Some(begin_index),
                end_of_pass_write_index: Some(end_index),
            }),
            occlusion_query_set: None,
        });

        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.draw(0..3, 0..1);
        Ok(())
    }

    /// Timed fullscreen pass for the temporal resolve (history + neighborhood clamp).
    #[napi]
    pub fn render_taa_timed(
        &self,
        view: &WgpuTextureView,
        pipeline: &WgpuRenderPipeline,
        bind_group: &WgpuBindGroup,
        query_set: &WgpuQuerySet,
        begin_index: u32,
        end_index: u32,
    ) -> Result<()> {
        self.render_fullscreen_timed(view, pipeline, bind_group, query_set, begin_index, end_index)
    }

    /// Generic buffer copy (used to read back indirect draw arguments).
    #[napi]
    pub fn copy_buffer_to_buffer(
        &self,
        source: &WgpuBuffer,
        destination: &WgpuBuffer,
        size: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        encoder.copy_buffer_to_buffer(&source.buffer, 0, &destination.buffer, 0, size as u64);
        Ok(())
    }

    /// Copies a resolved frame into the history texture for the next frame.
    #[napi]
    pub fn copy_texture_to_texture(
        &self,
        source: &WgpuTexture,
        destination: &WgpuTexture,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        encoder.copy_texture_to_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &source.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyTextureInfo {
                texture: &destination.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::Extent3d {
                width: source.width.min(destination.width),
                height: source.height.min(destination.height),
                depth_or_array_layers: 1,
            },
        );
        Ok(())
    }

    #[napi]
    pub fn resolve_timestamp_query(
        &self,
        query_set: &WgpuQuerySet,
        count: u32,
        resolve_buffer: &WgpuBuffer,
        read_buffer: &WgpuBuffer,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        encoder.resolve_query_set(&query_set.query_set, 0..count, &resolve_buffer.buffer, 0);
        encoder.copy_buffer_to_buffer(&resolve_buffer.buffer, 0, &read_buffer.buffer, 0, (count * 8) as u64);
        Ok(())
    }

    #[napi]
    pub fn copy_texture_to_buffer(
        &self,
        texture: &WgpuTexture,
        buffer: &WgpuBuffer,
        bytes_per_row: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;

        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &texture.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer.buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(bytes_per_row),
                    rows_per_image: Some(texture.height),
                },
            },
            wgpu::Extent3d {
                width: texture.width,
                height: texture.height,
                depth_or_array_layers: 1,
            },
        );
        Ok(())
    }

    #[napi]
    pub fn finish(&self) -> Result<WgpuCommandBuffer> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard
            .take()
            .ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        Ok(WgpuCommandBuffer {
            cmd: Arc::new(Mutex::new(Some(encoder.finish()))),
        })
    }

    #[napi]
    pub fn dispatch_compute(&self, pipeline: &WgpuComputePipeline, bind_group: &WgpuBindGroup, x: u32, y: u32, z: u32) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard.as_mut().ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: None, timestamp_writes: None });
        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.dispatch_workgroups(x, y, z);
        Ok(())
    }

    #[napi]
    pub fn dispatch_compute_timed(
        &self,
        pipeline: &WgpuComputePipeline,
        bind_group: &WgpuBindGroup,
        x: u32,
        y: u32,
        z: u32,
        query_set: &WgpuQuerySet,
        begin_index: u32,
        end_index: u32,
    ) -> Result<()> {
        let mut guard = self.encoder.lock().unwrap();
        let encoder = guard.as_mut().ok_or_else(|| Error::from_reason("CommandEncoder already finished"))?;
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: None,
            timestamp_writes: Some(wgpu::ComputePassTimestampWrites {
                query_set: &query_set.query_set,
                beginning_of_pass_write_index: Some(begin_index),
                end_of_pass_write_index: Some(end_index),
            }),
        });
        pass.set_pipeline(&pipeline.pipeline);
        pass.set_bind_group(0, bind_group.bind_group.as_ref(), &[]);
        pass.dispatch_workgroups(x, y, z);
        Ok(())
    }

}

#[napi]
pub struct WgpuCommandBuffer {
    cmd: Arc<Mutex<Option<wgpu::CommandBuffer>>>,
}

