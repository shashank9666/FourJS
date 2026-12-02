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
}

#[napi]
pub struct WgpuCommandBuffer {
    cmd: Arc<Mutex<Option<wgpu::CommandBuffer>>>,
}
