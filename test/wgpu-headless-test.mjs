import WGPUBackend from '../src/renderers/wgpu/WGPUBackend.js';

const backend = new WGPUBackend( { powerPreference: 'high-performance' } );
await backend.init();
console.log( 'Adapter:', backend.adapterInfo );

const width = 64, height = 64;
const bytesPerRow = 256; // aligned to 256 bytes
const tex = backend.createTexture( width, height, 'rgba8unorm', 0x10 | 0x01 ); // RENDER_ATTACHMENT | COPY_SRC
const view = tex.createView();

const wgsl = `
@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4<f32> {
  var pos = array<vec2<f32>, 3>(
    vec2<f32>(0.0, 0.8),
    vec2<f32>(-0.8, -0.8),
    vec2<f32>(0.8, -0.8)
  );
  return vec4<f32>(pos[idx], 0.0, 1.0);
}
@fragment
fn fs_main() -> @location(0) vec4<f32> {
  return vec4<f32>(1.0, 0.2, 0.0, 1.0);
}
`;

const shader = backend.createShaderModule( wgsl );
const pipeline = backend.createRenderPipeline( shader, 'vs_main', 'fs_main', 'rgba8unorm' );
const readback = backend.createBuffer( bytesPerRow * height, 0x08 | 0x01 ); // COPY_DST | MAP_READ

const encoder = backend.createCommandEncoder();
encoder.renderClearAndDraw( view, pipeline, 3, 0.0, 0.0, 0.0, 1.0 );
encoder.copyTextureToBuffer( tex, readback, bytesPerRow );
const cmd = encoder.finish();

backend.submit( cmd );
const pixels = backend.readBuffer( readback );

// Sample center pixel (32, 32)
const offset = 32 * bytesPerRow + 32 * 4;
console.log( 'Center pixel RGBA:', [ pixels[ offset ], pixels[ offset + 1 ], pixels[ offset + 2 ], pixels[ offset + 3 ] ] );
