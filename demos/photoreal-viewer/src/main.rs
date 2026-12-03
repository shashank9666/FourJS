use std::io::{BufWriter, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Arc;
use std::time::Instant;

use winit::application::ApplicationHandler;
use winit::event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::window::{Window, WindowId};

const RENDER_W: usize = 1920;
const RENDER_H: usize = 1080;

struct RenderSettings {
    sun_elevation: f32,
    sun_azimuth: f32,
    sun_intensity: f32,
    ibl_intensity: f32,
    sky_zenith: f32,
    exposure: f32,
    tonemap_mode: u32,
    god_rays: f32,
    refraction: f32,
    move_speed: f32,
    auto_exposure: bool,
    local_exposure: bool,
    dof_enabled: bool,
    f_stop: f32,
    atmosphere: bool,
    fog_density: f32,
    cloud_coverage: f32,
}

impl Default for RenderSettings {
    fn default() -> Self {
        Self {
            sun_elevation: 22.0,
            sun_azimuth: -75.0,
            sun_intensity: 5.5,
            ibl_intensity: 0.80,
            sky_zenith: 1.0,
            exposure: 1.05,
            tonemap_mode: 0,
            god_rays: 0.65,
            refraction: 0.85,
            move_speed: 6.0,
            auto_exposure: false,
            local_exposure: true,
            dof_enabled: false,
            f_stop: 4.0,
            atmosphere: true,
            fog_density: 0.004,
            cloud_coverage: 0.35,
        }
    }
}

struct FourJsBridge {
    _child: Child,
    stdin: BufWriter<ChildStdin>,
    stdout: ChildStdout,
    frame_buf: Vec<u8>,
}

impl FourJsBridge {
    fn spawn() -> Self {
        let mut child = Command::new("node")
            .arg("render-fourjs.mjs")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("Failed to spawn `node render-fourjs.mjs`. Run from demos/photoreal-viewer.");

        let stdin = BufWriter::new(child.stdin.take().unwrap());
        let stdout = child.stdout.take().unwrap();
        Self {
            _child: child,
            stdin,
            stdout,
            frame_buf: vec![0u8; RENDER_W * RENDER_H * 4],
        }
    }

    fn render_frame(&mut self, yaw: f32, pitch: f32, distance: f32, target: [f32; 3], s: &RenderSettings) -> &[u8] {
        let json = format!(
            "{{\"yaw\":{},\"pitch\":{},\"distance\":{},\"tx\":{},\"ty\":{},\"tz\":{},\"sun_elevation\":{},\"sun_azimuth\":{},\"sun_intensity\":{},\"ibl_intensity\":{},\"sky_zenith\":{},\"exposure\":{},\"tonemap_mode\":{},\"god_rays\":{},\"refraction\":{},\"auto_exposure\":{},\"local_exposure\":{},\"dof_enabled\":{},\"f_stop\":{},\"atmosphere\":{},\"fog_density\":{},\"cloud_coverage\":{}}}\n",
            yaw,
            pitch,
            distance,
            target[0],
            target[1],
            target[2],
            s.sun_elevation,
            s.sun_azimuth,
            s.sun_intensity,
            s.ibl_intensity,
            s.sky_zenith,
            s.exposure,
            s.tonemap_mode,
            s.god_rays,
            s.refraction,
            s.auto_exposure,
            s.local_exposure,
            s.dof_enabled,
            s.f_stop,
            s.atmosphere,
            s.fog_density,
            s.cloud_coverage
        );
        self.stdin.write_all(json.as_bytes()).unwrap();
        self.stdin.flush().unwrap();
        self.stdout.read_exact(&mut self.frame_buf).unwrap();
        &self.frame_buf
    }
}

struct ViewerState {
    window: Arc<Window>,
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,

    egui_ctx: egui::Context,
    egui_state: egui_winit::State,
    egui_renderer: egui_wgpu::Renderer,
    preview_tex: Option<egui::TextureHandle>,

    bridge: FourJsBridge,
    yaw: f32,
    pitch: f32,
    distance: f32,
    target: [f32; 3],
    dragging: bool,
    last_cursor: Option<(f64, f64)>,
    settings: RenderSettings,
    last_frame: Instant,
    fps_smooth: f32,
}

impl ViewerState {
    fn new(window: Arc<Window>) -> Self {
        let size = window.inner_size();
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::all(),
            ..Default::default()
        });
        let surface = instance.create_surface(window.clone()).unwrap();
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: Some(&surface),
            force_fallback_adapter: false,
        }))
        .expect("Failed to find GPU adapter");

        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("FourJS UI Device"),
                ..Default::default()
            },
            None,
        ))
        .expect("Failed to create device");

        let caps = surface.get_capabilities(&adapter);
        let format = caps
            .formats
            .iter()
            .copied()
            .find(|f| f.is_srgb())
            .unwrap_or(caps.formats[0]);

        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            width: size.width.max(1),
            height: size.height.max(1),
            present_mode: wgpu::PresentMode::AutoVsync,
            alpha_mode: caps.alpha_modes[0],
            view_formats: vec![],
            desired_maximum_frame_latency: 2,
        };
        surface.configure(&device, &config);

        let egui_ctx = egui::Context::default();
        let egui_state = egui_winit::State::new(
            egui_ctx.clone(),
            egui::ViewportId::ROOT,
            &window,
            Some(window.scale_factor() as f32),
            None,
            None,
        );
        let egui_renderer = egui_wgpu::Renderer::new(&device, format, None, 1, false);

        Self {
            window,
            surface,
            device,
            queue,
            config,
            egui_ctx,
            egui_state,
            egui_renderer,
            preview_tex: None,
            bridge: FourJsBridge::spawn(),
            yaw: 0.72,
            pitch: 0.65,
            distance: 22.0,
            target: [0.0, 1.5, 0.0],
            dragging: false,
            last_cursor: None,
            settings: RenderSettings::default(),
            last_frame: Instant::now(),
            fps_smooth: 30.0,
        }
    }

    fn resize(&mut self, width: u32, height: u32) {
        if width == 0 || height == 0 {
            return;
        }
        self.config.width = width;
        self.config.height = height;
        self.surface.configure(&self.device, &self.config);
    }

    fn render(&mut self) {
        let now = Instant::now();
        let dt = (now - self.last_frame).as_secs_f32().max(0.0001);
        self.last_frame = now;
        self.fps_smooth = self.fps_smooth * 0.9 + (1.0 / dt) * 0.1;

        // Keyboard input is read inside egui_ctx.run(raw_input, ...) below

        let rgba = self
            .bridge
            .render_frame(self.yaw, self.pitch, self.distance, self.target, &self.settings);
        let img = egui::ColorImage::from_rgba_unmultiplied([RENDER_W, RENDER_H], rgba);
        match &mut self.preview_tex {
            Some(tex) => tex.set(img, egui::TextureOptions::LINEAR),
            None => {
                self.preview_tex = Some(self.egui_ctx.load_texture(
                    "fourjs_frame",
                    img,
                    egui::TextureOptions::LINEAR,
                ));
            }
        }

        let output = match self.surface.get_current_texture() {
            Ok(t) => t,
            Err(wgpu::SurfaceError::Lost | wgpu::SurfaceError::Outdated) => {
                self.resize(self.config.width, self.config.height);
                return;
            }
            Err(_) => return,
        };
        let view = output
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());

        let raw_input = self.egui_state.take_egui_input(&self.window);
        let tex_id = self.preview_tex.as_ref().map(|t| t.id());
        let full_output = self.egui_ctx.run(raw_input, |ctx| {
            let (fwd_x, fwd_z) = (-self.yaw.sin(), -self.yaw.cos());
            let (right_x, right_z) = (self.yaw.cos(), -self.yaw.sin());
            let mut speed = self.settings.move_speed * dt;
            ctx.input(|i| {
                if i.modifiers.shift {
                    speed *= 2.5;
                }
                if i.key_down(egui::Key::W) {
                    self.target[0] += fwd_x * speed;
                    self.target[2] += fwd_z * speed;
                }
                if i.key_down(egui::Key::S) {
                    self.target[0] -= fwd_x * speed;
                    self.target[2] -= fwd_z * speed;
                }
                if i.key_down(egui::Key::D) {
                    self.target[0] += right_x * speed;
                    self.target[2] += right_z * speed;
                }
                if i.key_down(egui::Key::A) {
                    self.target[0] -= right_x * speed;
                    self.target[2] -= right_z * speed;
                }
                if i.key_down(egui::Key::E) || i.key_down(egui::Key::Space) {
                    self.target[1] += speed;
                }
                if i.key_down(egui::Key::Q) {
                    self.target[1] -= speed;
                }
            });
            egui::SidePanel::left("controls")
                .default_width(270.0)
                .show(ctx, |ui| {
                    ui.heading("FourJS Photoreal UI");
                    ui.label(format!("FPS: {:.1}", self.fps_smooth));
                    ui.separator();
                    ui.add(
                        egui::Slider::new(&mut self.settings.sun_elevation, 5.0..=85.0)
                            .text("Sun Elevation"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.settings.sun_azimuth, -180.0..=180.0)
                            .text("Sun Azimuth"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.settings.sun_intensity, 0.0..=10.0)
                            .text("Sun Intensity"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.settings.ibl_intensity, 0.0..=3.0)
                            .text("IBL Intensity"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.settings.sky_zenith, 0.2..=2.5)
                            .text("Sky Zenith"),
                    );
                    ui.separator();
                    ui.add(
                        egui::Slider::new(&mut self.settings.exposure, 0.2..=3.0).text("Exposure"),
                    );
                    ui.horizontal(|ui| {
                        ui.label("Tone Map:");
                        ui.selectable_value(&mut self.settings.tonemap_mode, 0, "ACES");
                        ui.selectable_value(&mut self.settings.tonemap_mode, 1, "AgX");
                        ui.selectable_value(&mut self.settings.tonemap_mode, 2, "Reinhard");
                        ui.selectable_value(&mut self.settings.tonemap_mode, 3, "Neutral");
                    });
                    ui.separator();
                    ui.label("FourJS UE5 Pipeline");
                    ui.checkbox(&mut self.settings.auto_exposure, "Auto Exposure (Histogram)");
                    ui.checkbox(&mut self.settings.local_exposure, "Local Exposure");
                    ui.checkbox(&mut self.settings.dof_enabled, "Physical DOF");
                    if self.settings.dof_enabled {
                        ui.add(egui::Slider::new(&mut self.settings.f_stop, 1.4..=16.0).text("f-stop"));
                    }
                    ui.checkbox(&mut self.settings.atmosphere, "SkyAtmosphere & Fog");
                    if self.settings.atmosphere {
                        ui.add(egui::Slider::new(&mut self.settings.fog_density, 0.0..=0.05).text("Fog Density"));
                        ui.add(egui::Slider::new(&mut self.settings.cloud_coverage, 0.0..=0.8).text("Cloud Coverage"));
                    }
                    ui.separator();
                    ui.add(
                        egui::Slider::new(&mut self.settings.god_rays, 0.0..=1.5).text("God Rays"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.settings.refraction, 0.0..=1.5)
                            .text("Glass Refraction"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.settings.move_speed, 1.0..=20.0)
                            .text("Fly Speed"),
                    );
                    ui.label("WASD/QE: Move Pivot | Drag: Orbit | Scroll: Zoom");
                    if ui.button("Reset Camera").clicked() {
                        self.yaw = 0.72;
                        self.pitch = 0.65;
                        self.distance = 22.0;
                        self.target = [0.0, 1.5, 0.0];
                    }
                });

            egui::CentralPanel::default().show(ctx, |ui| {
                if let Some(id) = tex_id {
                    let avail = ui.available_size();
                    let resp = ui.add(
                        egui::Image::new(egui::load::SizedTexture::new(id, avail))
                            .sense(egui::Sense::click_and_drag()),
                    );
                    if resp.dragged_by(egui::PointerButton::Primary) {
                        let delta = resp.drag_delta();
                        self.yaw -= delta.x * 0.006;
                        self.pitch = (self.pitch + delta.y * 0.006).clamp(-0.2, 1.45);
                    }
                    if resp.dragged_by(egui::PointerButton::Secondary) {
                        let delta = resp.drag_delta();
                        let pan = self.distance * 0.0015;
                        let right_x = self.yaw.cos();
                        let right_z = -self.yaw.sin();
                        self.target[0] -= right_x * delta.x * pan;
                        self.target[2] -= right_z * delta.x * pan;
                        self.target[1] += delta.y * pan;
                    }
                    if resp.hovered() {
                        let scroll = ui.input(|i| i.smooth_scroll_delta.y);
                        if scroll != 0.0 {
                            self.distance = (self.distance - scroll * 0.03).clamp(2.5, 35.0);
                        }
                    }
                }
            });
        });

        self.egui_state
            .handle_platform_output(&self.window, full_output.platform_output);
        let paint_jobs = self
            .egui_ctx
            .tessellate(full_output.shapes, full_output.pixels_per_point);
        let screen_desc = egui_wgpu::ScreenDescriptor {
            size_in_pixels: [self.config.width, self.config.height],
            pixels_per_point: full_output.pixels_per_point,
        };

        for (id, delta) in &full_output.textures_delta.set {
            self.egui_renderer
                .update_texture(&self.device, &self.queue, *id, delta);
        }

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
        self.egui_renderer.update_buffers(
            &self.device,
            &self.queue,
            &mut encoder,
            &paint_jobs,
            &screen_desc,
        );

        {
            let mut pass = encoder
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("egui Pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &view,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    ..Default::default()
                })
                .forget_lifetime();
            self.egui_renderer
                .render(&mut pass, &paint_jobs, &screen_desc);
        }

        for id in &full_output.textures_delta.free {
            self.egui_renderer.free_texture(id);
        }

        self.queue.submit(std::iter::once(encoder.finish()));
        output.present();
    }
}

struct App {
    state: Option<ViewerState>,
}

impl ApplicationHandler for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.state.is_none() {
            let attrs = Window::default_attributes()
                .with_title("FourJS Photoreal Preview (FourJS WGPUBackend + Rust egui)")
                .with_inner_size(winit::dpi::LogicalSize::new(1280, 680));
            let window = Arc::new(event_loop.create_window(attrs).unwrap());
            self.state = Some(ViewerState::new(window));
        }
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        let Some(state) = self.state.as_mut() else {
            return;
        };
        if state.egui_state.on_window_event(&state.window, &event).consumed {
            return;
        }
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::Resized(size) => state.resize(size.width, size.height),
            WindowEvent::MouseInput {
                state: btn,
                button: MouseButton::Left,
                ..
            } => {
                state.dragging = btn == ElementState::Pressed;
                if !state.dragging {
                    state.last_cursor = None;
                }
            }
            WindowEvent::CursorMoved { position, .. } => {
                if state.dragging {
                    if let Some((lx, ly)) = state.last_cursor {
                        state.yaw -= (position.x - lx) as f32 * 0.006;
                        state.pitch =
                            (state.pitch + (position.y - ly) as f32 * 0.006).clamp(-1.2, 1.45);
                    }
                    state.last_cursor = Some((position.x, position.y));
                }
            }
            WindowEvent::MouseWheel { .. } => {}
            WindowEvent::RedrawRequested => {
                state.render();
                state.window.request_redraw();
            }
            _ => {}
        }
    }

    fn about_to_wait(&mut self, _event_loop: &ActiveEventLoop) {
        if let Some(state) = self.state.as_ref() {
            state.window.request_redraw();
        }
    }
}

fn main() {
    env_logger::init();
    let event_loop = EventLoop::new().unwrap();
    event_loop.set_control_flow(ControlFlow::Poll);
    let mut app = App { state: None };
    event_loop.run_app(&mut app).unwrap();
}
