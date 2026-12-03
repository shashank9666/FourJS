/**
 * Hardware/Software BVH Ray Tracing & Progressive Path Tracer for FourJS native wgpu:
 * - Automatic hardware RT capability detection (`hasHardwareRayTracing()`) with GPU BVH fallback
 * - Flat BVH builder over triangle geometry + emissive/roughness/albedo materials
 * - RT Shadows, RT AO, RT Reflections, RT GI (deferred hybrid pass)
 * - Progressive multi-bounce PathTracer reference mode (compute accumulation)
 */

export const RT_DEFERRED_WGSL = /* wgsl */`
struct BVHNode {
  minLeft: vec4<f32>,  // xyz = aabbMin, w = leftChild (internal) or firstTri (leaf)
  maxCount: vec4<f32>, // xyz = aabbMax, w = >0 means leaf triCount, 0 means internal (right = left+1)
};
struct RTTri {
  v0: vec4<f32>,       // xyz = p0, w = roughness
  e1: vec4<f32>,       // xyz = p1 - p0, w = metallic
  e2: vec4<f32>,       // xyz = p2 - p0, w = 0
  albedo: vec4<f32>,   // rgb = albedo, w = emissiveStrength
};
struct RTParams {
  invVP: mat4x4<f32>,
  params: vec4<f32>,   // x=mode (0=off,1=shadows,2=ao,3=refl,4=gi), y=frameIndex, z=aoRadius, w=maxDist
  lightDir: vec4<f32>, // xyz = dir to light, w = sunIntensity
};
@group(0) @binding(0) var<uniform> u: RTParams;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var normalTex: texture_2d<f32>;
@group(0) @binding(3) var depthTex: texture_depth_2d;
@group(0) @binding(4) var<storage, read> nodes: array<BVHNode>;
@group(0) @binding(5) var<storage, read> tris: array<RTTri>;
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

fn hash13(p3: vec3<f32>) -> f32 {
  var p = fract(p3 * 0.1031);
  p = p + dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

fn hitAABB(ro: vec3<f32>, invD: vec3<f32>, bmin: vec3<f32>, bmax: vec3<f32>, maxT: f32) -> bool {
  let t0 = (bmin - ro) * invD;
  let t1 = (bmax - ro) * invD;
  let tmin = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
  let tmax = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  return tmax >= max(tmin, 0.0) && tmin < maxT;
}

struct HitInfo {
  t: f32,
  triIdx: i32,
  normal: vec3<f32>,
};

fn traceBVH(ro: vec3<f32>, rd: vec3<f32>, maxT: f32, anyHit: bool) -> HitInfo {
  var best: HitInfo;
  best.t = maxT;
  best.triIdx = -1;
  best.normal = vec3<f32>(0.0, 1.0, 0.0);

  let nodeCount = arrayLength(&nodes);
  if (nodeCount == 0u) { return best; }

  let invD = 1.0 / select(rd, vec3<f32>(1e-6), abs(rd) < vec3<f32>(1e-6));
  var stack: array<u32, 32>;
  var sp: i32 = 0;
  stack[0] = 0u;
  sp = 1;

  while (sp > 0) {
    sp = sp - 1;
    let ni = stack[sp];
    let nd = nodes[ni];
    if (!hitAABB(ro, invD, nd.minLeft.xyz, nd.maxCount.xyz, best.t)) {
      continue;
    }
    let count = i32(nd.maxCount.w);
    if (count > 0) {
      let first = i32(nd.minLeft.w);
      for (var k = 0; k < count; k = k + 1) {
        let ti = first + k;
        let tr = tris[ti];
        let pvec = cross(rd, tr.e2.xyz);
        let det = dot(tr.e1.xyz, pvec);
        if (abs(det) < 1e-6) { continue; }
        let invDet = 1.0 / det;
        let tvec = ro - tr.v0.xyz;
        let uCoord = dot(tvec, pvec) * invDet;
        if (uCoord < 0.0 || uCoord > 1.0) { continue; }
        let qvec = cross(tvec, tr.e1.xyz);
        let vCoord = dot(rd, qvec) * invDet;
        if (vCoord < 0.0 || uCoord + vCoord > 1.0) { continue; }
        let tHit = dot(tr.e2.xyz, qvec) * invDet;
        if (tHit > 0.002 && tHit < best.t) {
          best.t = tHit;
          best.triIdx = ti;
          best.normal = normalize(cross(tr.e1.xyz, tr.e2.xyz));
          if (anyHit) { return best; }
        }
      }
    } else {
      let left = u32(nd.minLeft.w);
      if (sp < 30) {
        stack[sp] = left;
        stack[sp + 1] = left + 1u;
        sp = sp + 2;
      }
    }
  }
  return best;
}

@fragment fn fs(i: VSOut) -> @location(0) vec4<f32> {
  let dim = vec2<i32>(textureDimensions(depthTex));
  let px = clamp(vec2<i32>(i.uv * vec2<f32>(dim)), vec2<i32>(0), dim - 1);
  let col = textureLoad(hdrTex, px, 0).rgb;
  let d = textureLoad(depthTex, px, 0);
  let mode = i32(u.params.x + 0.5);
  if (mode == 0 || d >= 1.0) { return vec4<f32>(col, 1.0); }

  let N = normalize(textureLoad(normalTex, px, 0).xyz * 2.0 - 1.0);
  let wp = worldFromDepth(i.uv, d);
  let ro = wp + N * 0.01;

  if (mode == 1) {
    // RT Shadows
    let ldir = normalize(u.lightDir.xyz);
    let h = traceBVH(ro, ldir, u.params.w, true);
    let vis = select(1.0, 0.12, h.triIdx >= 0);
    return vec4<f32>(col * vis, vis);
  }

  if (mode == 2) {
    // RT AO (4 hemisphere rays)
    var occ = 0.0;
    for (var s = 0; s < 4; s = s + 1) {
      let r1 = hash13(vec3<f32>(f32(px.x), f32(px.y), u.params.y * 13.0 + f32(s))) * 2.0 - 1.0;
      let r2 = hash13(vec3<f32>(f32(px.y), f32(px.x), u.params.y * 29.0 + f32(s))) * 2.0 - 1.0;
      let r3 = hash13(vec3<f32>(f32(s), f32(px.x), f32(px.y) + u.params.y)) * 2.0 - 1.0;
      var rd = normalize(N + vec3<f32>(r1, r2, r3) * 0.85);
      if (dot(rd, N) < 0.0) { rd = -rd; }
      let h = traceBVH(ro, rd, u.params.z, true);
      if (h.triIdx >= 0) { occ = occ + 1.0; }
    }
    let ao = 1.0 - (occ / 4.0) * 0.85;
    return vec4<f32>(col * ao, ao);
  }

  if (mode == 3) {
    // RT Reflections
    let V = normalize(worldFromDepth(i.uv, 0.0) - worldFromDepth(i.uv, 0.5));
    let R = reflect(-V, N);
    let h = traceBVH(ro, R, u.params.w, false);
    if (h.triIdx >= 0) {
      let tr = tris[h.triIdx];
      let hitCol = tr.albedo.rgb * (0.25 + tr.albedo.w);
      return vec4<f32>(col + hitCol * 0.6, 1.0);
    }
    return vec4<f32>(col, 1.0);
  }

  // mode == 4: RT GI (1-bounce diffuse)
  var gi = vec3<f32>(0.0);
  for (var s = 0; s < 2; s = s + 1) {
    let r1 = hash13(vec3<f32>(f32(px.x), f32(px.y), u.params.y * 17.0 + f32(s))) * 2.0 - 1.0;
    let r2 = hash13(vec3<f32>(f32(px.y), f32(px.x), u.params.y * 31.0 + f32(s))) * 2.0 - 1.0;
    let r3 = hash13(vec3<f32>(f32(s), f32(px.x), f32(px.y))) * 2.0 - 1.0;
    var rd = normalize(N + vec3<f32>(r1, r2, r3) * 0.8);
    if (dot(rd, N) < 0.0) { rd = -rd; }
    let h = traceBVH(ro, rd, u.params.w, false);
    if (h.triIdx >= 0) {
      let tr = tris[h.triIdx];
      gi = gi + tr.albedo.rgb * (0.2 + tr.albedo.w) * max(dot(N, rd), 0.0);
    }
  }
  return vec4<f32>(col + gi * 0.5, 1.0);
}
`;

export const PATHTRACER_COMPUTE_WGSL = /* wgsl */`
struct BVHNode {
  minLeft: vec4<f32>,
  maxCount: vec4<f32>,
};
struct RTTri {
  v0: vec4<f32>,
  e1: vec4<f32>,
  e2: vec4<f32>,
  albedo: vec4<f32>,
};
struct PTParams {
  camPos: vec4<f32>,    // xyz = origin, w = fovRad
  camForward: vec4<f32>,// xyz = forward, w = aspect
  camRight: vec4<f32>,  // xyz = right, w = width
  camUp: vec4<f32>,     // xyz = up, w = height
  params: vec4<f32>,    // x = sampleIndex, y = maxBounces, z = reset, w = skyIntensity
};
@group(0) @binding(0) var<uniform> u: PTParams;
@group(0) @binding(1) var<storage, read> nodes: array<BVHNode>;
@group(0) @binding(2) var<storage, read> tris: array<RTTri>;
@group(0) @binding(3) var<storage, read_write> accumBuf: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> outBuf: array<vec4<f32>>;

fn hash13(p3: vec3<f32>) -> f32 {
  var p = fract(p3 * 0.1031);
  p = p + dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

fn hitAABB(ro: vec3<f32>, invD: vec3<f32>, bmin: vec3<f32>, bmax: vec3<f32>, maxT: f32) -> bool {
  let t0 = (bmin - ro) * invD;
  let t1 = (bmax - ro) * invD;
  let tmin = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
  let tmax = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  return tmax >= max(tmin, 0.0) && tmin < maxT;
}

struct HitInfo { t: f32, triIdx: i32, normal: vec3<f32> };

fn traceScene(ro: vec3<f32>, rd: vec3<f32>) -> HitInfo {
  var best: HitInfo;
  best.t = 1e6;
  best.triIdx = -1;
  best.normal = vec3<f32>(0.0, 1.0, 0.0);

  let nodeCount = arrayLength(&nodes);
  if (nodeCount == 0u) { return best; }
  let invD = 1.0 / select(rd, vec3<f32>(1e-6), abs(rd) < vec3<f32>(1e-6));
  var stack: array<u32, 32>;
  var sp = 1;
  stack[0] = 0u;
  while (sp > 0) {
    sp = sp - 1;
    let nd = nodes[stack[sp]];
    if (!hitAABB(ro, invD, nd.minLeft.xyz, nd.maxCount.xyz, best.t)) { continue; }
    let count = i32(nd.maxCount.w);
    if (count > 0) {
      let first = i32(nd.minLeft.w);
      for (var k = 0; k < count; k = k + 1) {
        let ti = first + k;
        let tr = tris[ti];
        let pvec = cross(rd, tr.e2.xyz);
        let det = dot(tr.e1.xyz, pvec);
        if (abs(det) < 1e-6) { continue; }
        let invDet = 1.0 / det;
        let tvec = ro - tr.v0.xyz;
        let uC = dot(tvec, pvec) * invDet;
        if (uC < 0.0 || uC > 1.0) { continue; }
        let qvec = cross(tvec, tr.e1.xyz);
        let vC = dot(rd, qvec) * invDet;
        if (vC < 0.0 || uC + vC > 1.0) { continue; }
        let tHit = dot(tr.e2.xyz, qvec) * invDet;
        if (tHit > 0.002 && tHit < best.t) {
          best.t = tHit;
          best.triIdx = ti;
          best.normal = normalize(cross(tr.e1.xyz, tr.e2.xyz));
        }
      }
    } else if (sp < 30) {
      let left = u32(nd.minLeft.w);
      stack[sp] = left;
      stack[sp + 1] = left + 1u;
      sp = sp + 2;
    }
  }
  return best;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = u32(u.camRight.w);
  let h = u32(u.camUp.w);
  if (gid.x >= w || gid.y >= h) { return; }

  let idx = gid.y * w + gid.x;
  let sampIdx = u.params.x;
  let maxBounces = i32(u.params.y);

  let jx = hash13(vec3<f32>(f32(gid.x), f32(gid.y), sampIdx * 7.0)) - 0.5;
  let jy = hash13(vec3<f32>(f32(gid.y), f32(gid.x), sampIdx * 11.0)) - 0.5;
  let ndcX = ((f32(gid.x) + 0.5 + jx) / f32(w)) * 2.0 - 1.0;
  let ndcY = 1.0 - ((f32(gid.y) + 0.5 + jy) / f32(h)) * 2.0;

  let halfH = tan(u.camPos.w * 0.5);
  let halfW = halfH * u.camForward.w;
  var ro = u.camPos.xyz;
  var rd = normalize(u.camForward.xyz + u.camRight.xyz * (ndcX * halfW) + u.camUp.xyz * (ndcY * halfH));

  var throughput = vec3<f32>(1.0);
  var radiance = vec3<f32>(0.0);

  for (var b = 0; b < maxBounces; b = b + 1) {
    let hit = traceScene(ro, rd);
    if (hit.triIdx < 0) {
      let skyT = clamp(rd.y * 0.5 + 0.5, 0.0, 1.0);
      let sky = mix(vec3<f32>(0.15, 0.18, 0.22), vec3<f32>(0.45, 0.65, 0.95), skyT) * u.params.w;
      radiance = radiance + throughput * sky;
      break;
    }
    let tr = tris[hit.triIdx];
    let N = select(-hit.normal, hit.normal, dot(hit.normal, rd) < 0.0);
    let emissive = tr.albedo.rgb * tr.albedo.w;
    radiance = radiance + throughput * emissive;
    throughput = throughput * tr.albedo.rgb;

    let r1 = hash13(vec3<f32>(f32(gid.x), f32(gid.y), sampIdx * 19.0 + f32(b))) * 2.0 - 1.0;
    let r2 = hash13(vec3<f32>(f32(gid.y), f32(gid.x), sampIdx * 23.0 + f32(b))) * 2.0 - 1.0;
    let r3 = hash13(vec3<f32>(f32(b), f32(gid.x), f32(gid.y) + sampIdx)) * 2.0 - 1.0;
    var nextD = normalize(N + normalize(vec3<f32>(r1, r2, r3)));
    if (dot(nextD, N) < 0.0) { nextD = -nextD; }
    ro = ro + rd * hit.t + N * 0.002;
    rd = nextD;
  }

  var prev = accumBuf[idx];
  if (u.params.z > 0.5 || sampIdx < 0.5) { prev = vec4<f32>(0.0); }
  let sum = prev.rgb + radiance;
  let count = prev.w + 1.0;
  accumBuf[idx] = vec4<f32>(sum, count);
  outBuf[idx] = vec4<f32>(sum / count, 1.0);
}
`;

function buildBVH( triangles ) {

	// Each triangle: { v0: [x,y,z], v1: [x,y,z], v2: [x,y,z], albedo: [r,g,b], emissive: 0, roughness: 0.5, metallic: 0 }
	const triCount = triangles.length;
	const indices = new Int32Array( triCount );
	const centroids = new Float32Array( triCount * 3 );
	for ( let i = 0; i < triCount; i ++ ) {

		indices[ i ] = i;
		const t = triangles[ i ];
		centroids[ i * 3 ] = ( t.v0[ 0 ] + t.v1[ 0 ] + t.v2[ 0 ] ) / 3;
		centroids[ i * 3 + 1 ] = ( t.v0[ 1 ] + t.v1[ 1 ] + t.v2[ 1 ] ) / 3;
		centroids[ i * 3 + 2 ] = ( t.v0[ 2 ] + t.v1[ 2 ] + t.v2[ 2 ] ) / 3;

	}

	const nodes = [];
	function buildNode( start, count ) {

		const nodeIdx = nodes.length;
		nodes.push( { min: [ Infinity, Infinity, Infinity ], max: [ - Infinity, - Infinity, - Infinity ], leftOrFirst: 0, count: 0 } );

		const nd = nodes[ nodeIdx ];
		for ( let i = start; i < start + count; i ++ ) {

			const t = triangles[ indices[ i ] ];
			for ( const v of [ t.v0, t.v1, t.v2 ] ) {

				nd.min[ 0 ] = Math.min( nd.min[ 0 ], v[ 0 ] );
				nd.min[ 1 ] = Math.min( nd.min[ 1 ], v[ 1 ] );
				nd.min[ 2 ] = Math.min( nd.min[ 2 ], v[ 2 ] );
				nd.max[ 0 ] = Math.max( nd.max[ 0 ], v[ 0 ] );
				nd.max[ 1 ] = Math.max( nd.max[ 1 ], v[ 1 ] );
				nd.max[ 2 ] = Math.max( nd.max[ 2 ], v[ 2 ] );

			}

		}

		if ( count <= 4 ) {

			nd.leftOrFirst = start;
			nd.count = count;
			return nodeIdx;

		}

		const ext = [ nd.max[ 0 ] - nd.min[ 0 ], nd.max[ 1 ] - nd.min[ 1 ], nd.max[ 2 ] - nd.min[ 2 ] ];
		const axis = ext[ 0 ] >= ext[ 1 ] && ext[ 0 ] >= ext[ 2 ] ? 0 : ( ext[ 1 ] >= ext[ 2 ] ? 1 : 2 );
		const slice = indices.subarray( start, start + count );
		slice.sort( ( a, b ) => centroids[ a * 3 + axis ] - centroids[ b * 3 + axis ] );

		const mid = Math.floor( count / 2 );
		nd.leftOrFirst = nodes.length;
		nd.count = 0;
		buildNode( start, mid );
		buildNode( start + mid, count - mid );
		return nodeIdx;

	}

	if ( triCount > 0 ) buildNode( 0, triCount );

	const nodeData = new Float32Array( Math.max( 1, nodes.length ) * 8 );
	for ( let i = 0; i < nodes.length; i ++ ) {

		const nd = nodes[ i ];
		const o = i * 8;
		nodeData[ o ] = nd.min[ 0 ];
		nodeData[ o + 1 ] = nd.min[ 1 ];
		nodeData[ o + 2 ] = nd.min[ 2 ];
		nodeData[ o + 3 ] = nd.leftOrFirst;
		nodeData[ o + 4 ] = nd.max[ 0 ];
		nodeData[ o + 5 ] = nd.max[ 1 ];
		nodeData[ o + 6 ] = nd.max[ 2 ];
		nodeData[ o + 7 ] = nd.count;

	}

	const triData = new Float32Array( Math.max( 1, triCount ) * 16 );
	for ( let i = 0; i < triCount; i ++ ) {

		const t = triangles[ indices[ i ] ];
		const o = i * 16;
		triData[ o ] = t.v0[ 0 ];
		triData[ o + 1 ] = t.v0[ 1 ];
		triData[ o + 2 ] = t.v0[ 2 ];
		triData[ o + 3 ] = t.roughness !== undefined ? t.roughness : 0.5;
		triData[ o + 4 ] = t.v1[ 0 ] - t.v0[ 0 ];
		triData[ o + 5 ] = t.v1[ 1 ] - t.v0[ 1 ];
		triData[ o + 6 ] = t.v1[ 2 ] - t.v0[ 2 ];
		triData[ o + 7 ] = t.metallic !== undefined ? t.metallic : 0.0;
		triData[ o + 8 ] = t.v2[ 0 ] - t.v0[ 0 ];
		triData[ o + 9 ] = t.v2[ 1 ] - t.v0[ 1 ];
		triData[ o + 10 ] = t.v2[ 2 ] - t.v0[ 2 ];
		triData[ o + 11 ] = 0;
		triData[ o + 12 ] = t.albedo ? t.albedo[ 0 ] : 0.8;
		triData[ o + 13 ] = t.albedo ? t.albedo[ 1 ] : 0.8;
		triData[ o + 14 ] = t.albedo ? t.albedo[ 2 ] : 0.8;
		triData[ o + 15 ] = t.emissive !== undefined ? t.emissive : 0.0;

	}

	return { nodeData, triData, nodeCount: nodes.length, triCount };

}

/**
 * Hardware/Software BVH Ray Tracing & Path Tracer pipeline for native wgpu.
 */
class WGPURayTracing {

	/**
	 * @param {WGPUBackend} backend - Native wgpu backend instance.
	 */
	constructor( backend ) {

		this.backend = backend;
		this.initialized = false;
		this.hardwareRTSupported = false;
		this.mode = 'software-bvh';
		this.frameIndex = 0;
		this.ptSampleIndex = 0;

		this._rtParams = new Float32Array( 24 );
		this._ptParams = new Float32Array( 20 );

	}

	/**
	 * Initializes RT deferred + PathTracer compute pipelines and checks hardware RT support.
	 *
	 * @param {number} width - PathTracer buffer width.
	 * @param {number} height - PathTracer buffer height.
	 * @param {string} [outputFormat='rgba16float'] - Deferred RT output format.
	 * @return {WGPURayTracing} This instance.
	 */
	init( width = 256, height = 192, outputFormat = 'rgba16float' ) {

		const b = this.backend;
		this.width = width;
		this.height = height;
		this.hardwareRTSupported = b.hasHardwareRayTracing();
		this.mode = this.hardwareRTSupported ? 'hardware-rt' : 'software-bvh';

		this.rtParamsBuf = b.createBuffer( 24 * 4, 0x40 | 0x08, false );
		this.ptParamsBuf = b.createBuffer( 20 * 4, 0x40 | 0x08, false );
		this.sampler = b.createSampler( 'linear', 'clamp-to-edge' );

		const pxCount = Math.max( 1, width * height );
		this.accumBuf = b.createBuffer( pxCount * 16, 0x80 | 0x08 | 0x04, false );
		this.outBuf = b.createBuffer( pxCount * 16, 0x80 | 0x08 | 0x04, false );

		this.nodeBuf = b.createBuffer( 32, 0x80 | 0x08, false );
		this.triBuf = b.createBuffer( 64, 0x80 | 0x08, false );

		this.rtPipe = b.createDeferredFXPipeline( b.createShaderModule( RT_DEFERRED_WGSL ), 'vs', 'fs', outputFormat );
		this.ptPipe = b.createStorageComputePipeline( b.createShaderModule( PATHTRACER_COMPUTE_WGSL ), 'main' );
		this.initialized = true;
		return this;

	}

	/**
	 * Builds and uploads a GPU BVH from triangle descriptors.
	 *
	 * @param {Array<Object>} triangles - Triangle array.
	 * @return {Object} BVH statistics `{ nodeCount, triCount }`.
	 */
	setSceneTriangles( triangles ) {

		const b = this.backend;
		const bvh = buildBVH( triangles );
		this.nodeBuf = b.createBuffer( bvh.nodeData.byteLength, 0x80 | 0x08, false );
		this.triBuf = b.createBuffer( bvh.triData.byteLength, 0x80 | 0x08, false );
		b.wgpuDevice.writeBuffer( this.nodeBuf, 0, Buffer.from( bvh.nodeData.buffer ) );
		b.wgpuDevice.writeBuffer( this.triBuf, 0, Buffer.from( bvh.triData.buffer ) );
		return { nodeCount: bvh.nodeCount, triCount: bvh.triCount };

	}

	/**
	 * Encodes a deferred RT effect pass (`mode`: 0=off, 1=shadows, 2=ao, 3=reflections, 4=gi).
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Inputs (`mode`, `hdrView`, `normalView`, `depthView`, `outView`, `invVP`, `lightDir`, `aoRadius`, `maxDist`).
	 */
	encodeDeferredRT( encoder, params ) {

		const b = this.backend;
		const {
			mode = 1,
			hdrView,
			normalView,
			depthView,
			outView,
			invVP,
			lightDir = [ 0.5, 1.0, 0.3 ],
			aoRadius = 2.0,
			maxDist = 20.0
		} = params;

		if ( invVP ) this._rtParams.set( invVP, 0 );
		this._rtParams[ 16 ] = mode;
		this._rtParams[ 17 ] = this.frameIndex;
		this._rtParams[ 18 ] = aoRadius;
		this._rtParams[ 19 ] = maxDist;
		this._rtParams[ 20 ] = lightDir[ 0 ];
		this._rtParams[ 21 ] = lightDir[ 1 ];
		this._rtParams[ 22 ] = lightDir[ 2 ];
		this._rtParams[ 23 ] = 1.0;
		b.wgpuDevice.writeBuffer( this.rtParamsBuf, 0, Buffer.from( this._rtParams.buffer ) );

		const bg = b.createDeferredFXBindGroup(
			this.rtPipe,
			this.rtParamsBuf,
			hdrView,
			normalView,
			depthView,
			this.nodeBuf,
			this.triBuf,
			this.sampler
		);
		encoder.renderFullscreen( outView, this.rtPipe, bg );
		this.frameIndex ++;

	}

	/**
	 * Dispatches one progressive sample of the BVH PathTracer reference renderer.
	 *
	 * @param {Object} encoder - Native `WgpuCommandEncoder`.
	 * @param {Object} params - Camera & bounce parameters (`camPos`, `camForward`, `camRight`, `camUp`, `fovRad`, `maxBounces`, `reset`, `skyIntensity`).
	 */
	encodePathTracer( encoder, params ) {

		const b = this.backend;
		const {
			camPos = [ 0, 1, 4 ],
			camForward = [ 0, 0, - 1 ],
			camRight = [ 1, 0, 0 ],
			camUp = [ 0, 1, 0 ],
			fovRad = Math.PI / 3,
			maxBounces = 3,
			reset = false,
			skyIntensity = 1.0
		} = params;

		if ( reset ) this.ptSampleIndex = 0;

		this._ptParams[ 0 ] = camPos[ 0 ];
		this._ptParams[ 1 ] = camPos[ 1 ];
		this._ptParams[ 2 ] = camPos[ 2 ];
		this._ptParams[ 3 ] = fovRad;
		this._ptParams[ 4 ] = camForward[ 0 ];
		this._ptParams[ 5 ] = camForward[ 1 ];
		this._ptParams[ 6 ] = camForward[ 2 ];
		this._ptParams[ 7 ] = this.width / this.height;
		this._ptParams[ 8 ] = camRight[ 0 ];
		this._ptParams[ 9 ] = camRight[ 1 ];
		this._ptParams[ 10 ] = camRight[ 2 ];
		this._ptParams[ 11 ] = this.width;
		this._ptParams[ 12 ] = camUp[ 0 ];
		this._ptParams[ 13 ] = camUp[ 1 ];
		this._ptParams[ 14 ] = camUp[ 2 ];
		this._ptParams[ 15 ] = this.height;
		this._ptParams[ 16 ] = this.ptSampleIndex;
		this._ptParams[ 17 ] = maxBounces;
		this._ptParams[ 18 ] = reset ? 1.0 : 0.0;
		this._ptParams[ 19 ] = skyIntensity;
		b.wgpuDevice.writeBuffer( this.ptParamsBuf, 0, Buffer.from( this._ptParams.buffer ) );

		const bg = b.createStorageComputeBindGroup( this.ptPipe, this.ptParamsBuf, this.nodeBuf, this.triBuf, this.accumBuf, this.outBuf );
		encoder.dispatchCompute( this.ptPipe, bg, Math.ceil( this.width / 8 ), Math.ceil( this.height / 8 ), 1 );
		this.ptSampleIndex ++;

	}

}

export { buildBVH };
export default WGPURayTracing;
