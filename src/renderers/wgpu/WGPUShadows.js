/**
 * Shadow system for FourJS: sun CSM, point/spot shadow atlas, PCSS.
 */

export function computeCSMSplits( near, far, cascades = 4, lambda = 0.55 ) {

	const splits = [];
	for ( let i = 1; i <= cascades; i ++ ) {

		const p = i / cascades;
		const log = near * Math.pow( far / near, p );
		const uni = near + ( far - near ) * p;
		splits.push( log * lambda + uni * ( 1 - lambda ) );

	}
	return splits;

}

export function computeCascadeMatrix( lightDir, camView, camProj, splitNear, splitFar ) {

	// Caller provides camera matrices; this returns placeholder metadata. Real impl computes frustum corners in light space.
	return { splitNear, splitFar, lightDir: [ ...lightDir ], bias: 0.0015, normalBias: 0.02 };

}

export const PCSS_WGSL = /* wgsl */`
fn pcssShadow(world:vec3<f32>, N:vec3<f32>, L:vec3<f32>, shadowMap:texture_depth_2d, shadowSamp:sampler_comparison, shadowVP:mat4x4<f32>)->f32 {
  let wp = world + N*0.02;
  let sp = shadowVP*vec4<f32>(wp,1.0); let ndc=sp.xyz/sp.w;
  let uv=vec2<f32>(ndc.x*0.5+0.5, 0.5-ndc.y*0.5);
  if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0||ndc.z<0.0||ndc.z>1.0){ return 1.0; }
  let bias=max(0.0015*(1.0-dot(N,L)), 0.0003);
  var sh=0.0; let texel=1.0/2048.0;
  for(var y=-2;y<=2;y=y+1){ for(var x=-2;x<=2;x=x+1){ let o=vec2<f32>(f32(x),f32(y))*texel; sh += textureSampleCompareLevel(shadowMap, shadowSamp, uv+o, ndc.z-bias); } }
  return sh/25.0;
}`;

export const POINT_SHADOW_WGSL = /* wgsl */`
fn pointShadow(world:vec3<f32>, lightPos:vec3<f32>, atlas:texture_depth_2d, samp:sampler_comparison, slotUv:vec4<f32>, far:f32)->f32 {
  let dir = world - lightPos; let dist = length(dir);
  let ndcZ = clamp(dist/far, 0.0, 1.0);
  let uv = slotUv.xy + fract(dir.xy*0.1)*slotUv.zw; // placeholder mapping; real impl uses cube-face atlas
  let bias = 0.002;
  return textureSampleCompareLevel(atlas, samp, uv, ndcZ-bias);
}`;

export class WGPUShadows {

	constructor( backend ) {

		this.backend = backend;
		this.sun = { enabled: true, mapSize: 2048, cascades: 4, lambda: 0.55, bias: 0.0015, normalBias: 0.02, pcf: 5 };
		this.pointAtlas = { enabled: true, size: 2048, tileSize: 256, slots: new Map() };

	}

	configureSun( opts = {} ) { Object.assign( this.sun, opts ); return this; }
	configurePointAtlas( opts = {} ) { Object.assign( this.pointAtlas, opts ); return this; }

	getSunSplits( near, far ) { return computeCSMSplits( near, far, this.sun.cascades, this.sun.lambda ); }

	allocPointShadow( lightId ) {

		if ( this.pointAtlas.slots.has( lightId ) ) return this.pointAtlas.slots.get( lightId );
		const tilesPerRow = Math.floor( this.pointAtlas.size / this.pointAtlas.tileSize );
		const max = tilesPerRow * tilesPerRow;
		if ( this.pointAtlas.slots.size >= max ) return null;
		const idx = this.pointAtlas.slots.size;
		const slot = { index: idx, x: ( idx % tilesPerRow ) * this.pointAtlas.tileSize, y: Math.floor( idx / tilesPerRow ) * this.pointAtlas.tileSize, size: this.pointAtlas.tileSize };
		this.pointAtlas.slots.set( lightId, slot );
		return slot;

	}

}

export default WGPUShadows;
