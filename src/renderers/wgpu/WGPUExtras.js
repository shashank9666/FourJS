/**
 * Material & rendering extras for FourJS native wgpu (§3.12):
 * - ReflectionCapture (sphere & box-projected parallax reflection captures + blending)
 * - SceneCapture2D descriptor
 * - MaterialParameterCollection (shared scalar/vector parameters across materials)
 * - PerInstanceCustomData (per-instance float4 custom data buffer)
 */

export const REFLECTION_CAPTURE_WGSL = /* wgsl */`
struct Capture {
  posRadius: vec4<f32>,   // xyz = center, w = influenceRadius
  boxMin: vec4<f32>,      // xyz = boxMin, w = isBoxProjected (1 or 0)
  boxMax: vec4<f32>,      // xyz = boxMax, w = brightness
  colorTint: vec4<f32>,   // rgb = capture tint, w = blendWeight
};
struct CapParams {
  invVP: mat4x4<f32>,
  params: vec4<f32>,      // x = captureCount, y = strength, z = 0, w = 0
};
@group(0) @binding(0) var<uniform> u: CapParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> captures: array<Capture>;
@group(0) @binding(5) var<storage, read> customData: array<vec4<f32>>;
@group(0) @binding(6) var samp: sampler;

struct VSOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2<f32>, 3>(vec2<f32>(-1.0, -3.0), vec2<f32>(3.0, 1.0), vec2<f32>(-1.0, 1.0));
  var o: VSOut;
  o.pos = vec4<f32>(p[i], 0.0, 1.0);
  o.uv = o.pos.xy * vec2<f32>(0.5, -0.5) + 0.5;
  return o;
}

fn worldFromDepth(uv: vec2<f32>, d: f32) -> vec3<f32> {
  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0, d, 1.0);
  let wp = u.invVP * ndc;
  return wp.xyz / wp.w;
}

fn boxParallax(wp: vec3<f32>, R: vec3<f32>, bmin: vec3<f32>, bmax: vec3<f32>, center: vec3<f32>) -> vec3<f32> {
  let invR = 1.0 / select(R, vec3<f32>(1e-5), abs(R) < vec3<f32>(1e-5));
  let firstP = (bmax - wp) * invR;
  let secondP = (bmin - wp) * invR;
  let furthest = max(firstP, secondP);
  let dist = min(min(furthest.x, furthest.y), furthest.z);
  let hit = wp + R * dist;
  return normalize(hit - center);
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let base = textureLoad(hdrTex, px, 0).rgb;
  let d = textureLoad(depthTex, px, 0);
  if (d >= 1.0) { return vec4<f32>(base, 1.0); }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let wp = worldFromDepth(i.uv, d);
  let V = normalize(worldFromDepth(i.uv, 0.0) - worldFromDepth(i.uv, 0.5));
  let R = reflect(-V, N);

  let count = u32(u.params.x);
  var reflAcc = vec3<f32>(0.0);
  var wSum = 0.0;

  for (var k = 0u; k < count; k = k + 1u) {
    let cap = captures[k];
    let dist = length(wp - cap.posRadius.xyz);
    if (dist < cap.posRadius.w) {
      let falloff = clamp(1.0 - dist / max(cap.posRadius.w, 1e-3), 0.0, 1.0);
      let w = falloff * cap.colorTint.w;
      var dir = R;
      if (cap.boxMin.w > 0.5) {
        dir = boxParallax(wp, R, cap.boxMin.xyz, cap.boxMax.xyz, cap.posRadius.xyz);
      }
      let skyGrad = mix(vec3<f32>(0.3, 0.25, 0.2), cap.colorTint.rgb, clamp(dir.y * 0.5 + 0.5, 0.0, 1.0));
      reflAcc = reflAcc + skyGrad * cap.boxMax.w * w;
      wSum = wSum + w;
    }
  }

  let refl = select(vec3<f32>(0.0), reflAcc / max(wSum, 1e-4), wSum > 0.0);
  return vec4<f32>(base + refl * u.params.y, 1.0);
}
`;

/**
 * Shared scalar/vector MaterialParameterCollection across shaders/materials.
 */
export class MaterialParameterCollection {

	constructor() {

		this.scalars = new Map();
		this.vectors = new Map();

	}

	setScalar( name, value ) {

		this.scalars.set( name, value );

	}

	getScalar( name, fallback = 0.0 ) {

		return this.scalars.has( name ) ? this.scalars.get( name ) : fallback;

	}

	setVector( name, vec4 ) {

		this.vectors.set( name, [ vec4[ 0 ], vec4[ 1 ], vec4[ 2 ], vec4[ 3 ] ] );

	}

	getVector( name ) {

		return this.vectors.get( name ) || [ 0, 0, 0, 0 ];

	}

}

/**
 * Manages ReflectionCaptures (sphere/box parallax), PerInstanceCustomData, and MaterialParameterCollections.
 */
class WGPUExtras {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.captureCount = 0;
		this.parameterCollections = new Map();
		this._params = new Float32Array( 20 );

	}

	/**
	 * Allocates capture, PerInstanceCustomData buffers, and reflection capture pipeline.
	 *
	 * @param {string} [outputFormat='rgba16float'] - Output texture format.
	 * @return {WGPUExtras} This instance.
	 */
	init( outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.captureBuf = b.createBuffer( 32 * 64, 0x80 | 0x08, false );
		this.customDataBuf = b.createBuffer( 1024 * 16, 0x80 | 0x08, false );
		this.paramsBuf = b.createBuffer( 20 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );
		this.capPipe = b.createDeferredFXPipeline( b.createShaderModule( REFLECTION_CAPTURE_WGSL ), 'vs', 'fs', outputFormat );
		this.initialized = true;
		return this;

	}

	/**
	 * Gets or creates a named MaterialParameterCollection.
	 *
	 * @param {string} name - Collection name.
	 * @return {MaterialParameterCollection} The collection.
	 */
	getParameterCollection( name ) {

		if ( ! this.parameterCollections.has( name ) ) {

			this.parameterCollections.set( name, new MaterialParameterCollection() );

		}

		return this.parameterCollections.get( name );

	}

	/**
	 * Uploads PerInstanceCustomData (`Float32Array` of `vec4` per instance).
	 *
	 * @param {Float32Array} data - Per-instance custom data.
	 */
	setPerInstanceCustomData( data ) {

		this.backend.wgpuDevice.writeBuffer( this.customDataBuf, 0, Buffer.from( data.buffer, data.byteOffset, Math.min( data.byteLength, 1024 * 16 ) ) );

	}

	/**
	 * Uploads ReflectionCapture descriptors (`{ position, radius, boxMin, boxMax, boxProjected, color, brightness, blendWeight }`).
	 *
	 * @param {Array<Object>} captures - Capture list (max 32).
	 */
	setReflectionCaptures( captures ) {

		const count = Math.min( captures.length, 32 );
		this.captureCount = count;
		const arr = new Float32Array( Math.max( 1, count ) * 16 );
		for ( let i = 0; i < count; i ++ ) {

			const c = captures[ i ];
			const o = i * 16;
			arr[ o ] = c.position[ 0 ];
			arr[ o + 1 ] = c.position[ 1 ];
			arr[ o + 2 ] = c.position[ 2 ];
			arr[ o + 3 ] = c.radius !== undefined ? c.radius : 10.0;
			arr[ o + 4 ] = c.boxMin ? c.boxMin[ 0 ] : - 5.0;
			arr[ o + 5 ] = c.boxMin ? c.boxMin[ 1 ] : - 5.0;
			arr[ o + 6 ] = c.boxMin ? c.boxMin[ 2 ] : - 5.0;
			arr[ o + 7 ] = c.boxProjected ? 1.0 : 0.0;
			arr[ o + 8 ] = c.boxMax ? c.boxMax[ 0 ] : 5.0;
			arr[ o + 9 ] = c.boxMax ? c.boxMax[ 1 ] : 5.0;
			arr[ o + 10 ] = c.boxMax ? c.boxMax[ 2 ] : 5.0;
			arr[ o + 11 ] = c.brightness !== undefined ? c.brightness : 1.0;
			arr[ o + 12 ] = c.color ? c.color[ 0 ] : 0.7;
			arr[ o + 13 ] = c.color ? c.color[ 1 ] : 0.85;
			arr[ o + 14 ] = c.color ? c.color[ 2 ] : 1.0;
			arr[ o + 15 ] = c.blendWeight !== undefined ? c.blendWeight : 1.0;

		}

		this.backend.wgpuDevice.writeBuffer( this.captureBuf, 0, Buffer.from( arr.buffer ) );

	}

	/**
	 * Encodes box/sphere parallax ReflectionCapture blending into `encoder`.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`hdrView`, `normalView`, `depthView`, `outView`, `invVP`, `strength`).
	 */
	encodeReflectionCaptures( encoder, params ) {

		const b = this.backend;
		const { hdrView, normalView, depthView, outView, invVP, strength = 0.5 } = params;

		if ( invVP ) this._params.set( invVP, 0 );
		this._params[ 16 ] = this.captureCount;
		this._params[ 17 ] = strength;
		b.wgpuDevice.writeBuffer( this.paramsBuf, 0, Buffer.from( this._params.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.capPipe,
			this.paramsBuf,
			hdrView,
			normalView,
			depthView,
			this.captureBuf,
			this.customDataBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.capPipe, bg );

	}

}

export default WGPUExtras;
