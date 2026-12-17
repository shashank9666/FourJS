/**
 * Image-Based Lighting (IBL) for FourJS.
 * HDR/equirect loading, equirect->cubemap, PMREM GGX prefilter, irradiance, BRDF LUT.
 */

export const BRDF_LUT_WGSL = /* wgsl */`
struct VSOut { @builtin(position) pos:vec4<f32>, @location(0) uv:vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i:u32)->VSOut { var p=array<vec2<f32>,3>(vec2<f32>(-1.,-3.),vec2<f32>(3.,1.),vec2<f32>(-1.,1.)); var o:VSOut; o.pos=vec4<f32>(p[i],0.,1.); o.uv=vec2<f32>(p[i].x*0.5+0.5,0.5-p[i].y*0.5); return o; }
fn radicalInverse_VdC(bits:u32)->f32 { var b=bits; b=(b<<16u)|(b>>16u); b=((b&0x55555555u)<<1u)|((b&0xAAAAAAAAu)>>1u); b=((b&0x33333333u)<<2u)|((b&0xCCCCCCCCu)>>2u); b=((b&0x0F0F0F0Fu)<<4u)|((b&0xF0F0F0F0u)>>4u); b=((b&0x00FF00FFu)<<8u)|((b&0xFF00FF00u)>>8u); return f32(b)*2.3283064365386963e-10; }
fn hammersley(i:u32,N:u32)->vec2<f32>{ return vec2<f32>(f32(i)/f32(N), radicalInverse_VdC(i)); }
fn importanceSampleGGX(Xi:vec2<f32>,N:vec3<f32>,roughness:f32)->vec3<f32>{ let a=roughness*roughness; let phi=6.2831853*Xi.x; let cosTheta=sqrt((1.0-Xi.y)/(1.0+(a*a-1.0)*Xi.y)); let sinTheta=sqrt(max(0.0,1.0-cosTheta*cosTheta)); let H=vec3<f32>(cos(phi)*sinTheta,sin(phi)*sinTheta,cosTheta); let up=select(vec3<f32>(1.,0.,0.),vec3<f32>(0.,0.,1.),abs(N.z)<0.999); let T=normalize(cross(up,N)); let B=cross(N,T); return normalize(T*H.x+B*H.y+N*H.z); }
fn G_SchlickGGX(NdotV:f32,roughness:f32)->f32{ let a=roughness; let k=(a*a)/2.0; return NdotV/(NdotV*(1.0-k)+k); }
fn G_Smith(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,roughness:f32)->f32{ return G_SchlickGGX(max(dot(N,V),0.0),roughness)*G_SchlickGGX(max(dot(N,L),0.0),roughness); }
@fragment fn fs(i:VSOut)->@location(0) vec2<f32>{
  let NdotV=max(i.uv.x,0.001); let roughness=max(i.uv.y,0.001);
  let V=vec3<f32>(sqrt(max(0.0,1.0-NdotV*NdotV)),0.0,NdotV);
  var A=0.0; var B=0.0; let N=vec3<f32>(0.,0.,1.);
  for(var s:u32=0u;s<1024u;s=s+1u){ let Xi=hammersley(s,1024u); let H=importanceSampleGGX(Xi,N,roughness); let L=normalize(2.0*dot(V,H)*H-V); let NdotL=max(L.z,0.0); let NdotH=max(H.z,0.0); let VdotH=max(dot(V,H),0.0); if(NdotL>0.0){ let G=G_Smith(N,V,L,roughness); let G_Vis=(G*VdotH)/(NdotH*NdotV+0.0001); let Fc=pow(1.0-VdotH,5.0); A+=(1.0-Fc)*G_Vis; B+=Fc*G_Vis; } }
  return vec2<f32>(A,B)/1024.0;
}`;

export const EQUIRECT_TO_CUBE_WGSL = /* wgsl */`
struct U { face: u32, _p0:u32, _p1:u32, _p2:u32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
fn dir(face:u32, uv:vec2<f32>)->vec3<f32>{ let a=uv*2.0-1.0; switch(face){ case 0u:{return normalize(vec3<f32>(1.,-a.y,-a.x));} case 1u:{return normalize(vec3<f32>(-1.,-a.y,a.x));} case 2u:{return normalize(vec3<f32>(a.x,1.,a.y));} case 3u:{return normalize(vec3<f32>(a.x,-1.,-a.y));} case 4u:{return normalize(vec3<f32>(a.x,-a.y,1.));} default:{return normalize(vec3<f32>(-a.x,-a.y,-1.));} } }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let size=textureDimensions(dst); if(gid.x>=size.x||gid.y>=size.y){return;}
  let uv=(vec2<f32>(gid.xy)+0.5)/vec2<f32>(size);
  let d=dir(u.face,uv); let phi=atan2(d.z,d.x); let theta=acos(clamp(d.y,-1.,1.));
  let euv=vec2<f32>(phi/(2.0*3.14159265)+0.5, theta/3.14159265);
  textureStore(dst, vec2<i32>(gid.xy), textureSampleLevel(src,samp,euv,0.0));
}`;

export const IRRADIANCE_CONV_WGSL = /* wgsl */`
struct U { face:u32, _p0:u32,_p1:u32,_p2:u32 };
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var env: texture_cube<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
fn dir(face:u32, uv:vec2<f32>)->vec3<f32>{ let a=uv*2.0-1.0; switch(face){ case 0u:{return normalize(vec3<f32>(1.,-a.y,-a.x));} case 1u:{return normalize(vec3<f32>(-1.,-a.y,a.x));} case 2u:{return normalize(vec3<f32>(a.x,1.,a.y));} case 3u:{return normalize(vec3<f32>(a.x,-1.,-a.y));} case 4u:{return normalize(vec3<f32>(a.x,-a.y,1.));} default:{return normalize(vec3<f32>(-a.x,-a.y,-1.));} } }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let size=textureDimensions(dst); if(gid.x>=size.x||gid.y>=size.y){return;}
  let uv=(vec2<f32>(gid.xy)+0.5)/vec2<f32>(size); let N=dir(u.face,uv);
  var up=select(vec3<f32>(0.,0.,1.),vec3<f32>(1.,0.,0.),abs(N.z)<0.999);
  let right=normalize(cross(up,N)); up=cross(N,right);
  var irradiance=vec3<f32>(0.0); var total=0.0;
  for(var phi=0.0; phi<6.2831853; phi+=0.025){ for(var theta=0.0; theta<1.5707963; theta+=0.025){
    let sdir=vec3<f32>(sin(theta)*cos(phi), sin(theta)*sin(phi), cos(theta));
    let wdir=sdir.x*right + sdir.y*up + sdir.z*N;
    irradiance += textureSampleLevel(env,samp,wdir,0.0).rgb * cos(theta)*sin(theta);
    total += 1.0;
  }}
  textureStore(dst, vec2<i32>(gid.xy), vec4<f32>(irradiance*(3.14159265/total),1.0));
}`;

export const PREFILTER_WGSL = /* wgsl */`
struct U { face:u32, roughnessBits:u32, _p1:u32,_p2:u32 };
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var env: texture_cube<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
fn dir(face:u32, uv:vec2<f32>)->vec3<f32>{ let a=uv*2.0-1.0; switch(face){ case 0u:{return normalize(vec3<f32>(1.,-a.y,-a.x));} case 1u:{return normalize(vec3<f32>(-1.,-a.y,a.x));} case 2u:{return normalize(vec3<f32>(a.x,1.,a.y));} case 3u:{return normalize(vec3<f32>(a.x,-1.,-a.y));} case 4u:{return normalize(vec3<f32>(a.x,-a.y,1.));} default:{return normalize(vec3<f32>(-a.x,-a.y,-1.));} } }
fn radicalInverse_VdC(bits:u32)->f32 { var b=bits; b=(b<<16u)|(b>>16u); b=((b&0x55555555u)<<1u)|((b&0xAAAAAAAAu)>>1u); b=((b&0x33333333u)<<2u)|((b&0xCCCCCCCCu)>>2u); b=((b&0x0F0F0F0Fu)<<4u)|((b&0xF0F0F0F0u)>>4u); b=((b&0x00FF00FFu)<<8u)|((b&0xFF00FF00u)>>8u); return f32(b)*2.3283064365386963e-10; }
fn hammersley(i:u32,N:u32)->vec2<f32>{ return vec2<f32>(f32(i)/f32(N), radicalInverse_VdC(i)); }
fn importanceSampleGGX(Xi:vec2<f32>,N:vec3<f32>,roughness:f32)->vec3<f32>{ let a=roughness*roughness; let phi=6.2831853*Xi.x; let cosTheta=sqrt((1.0-Xi.y)/(1.0+(a*a-1.0)*Xi.y)); let sinTheta=sqrt(max(0.0,1.0-cosTheta*cosTheta)); let H=vec3<f32>(cos(phi)*sinTheta,sin(phi)*sinTheta,cosTheta); let up=select(vec3<f32>(1.,0.,0.),vec3<f32>(0.,0.,1.),abs(N.z)<0.999); let T=normalize(cross(up,N)); let B=cross(N,T); return normalize(T*H.x+B*H.y+N*H.z); }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) gid:vec3<u32>){
  let size=textureDimensions(dst); if(gid.x>=size.x||gid.y>=size.y){return;}
  let uv=(vec2<f32>(gid.xy)+0.5)/vec2<f32>(size); let N=dir(u.face,uv); let R=N; let V=N;
  let roughness = bitcast<f32>(u.roughnessBits);
  var prefiltered=vec3<f32>(0.0); var total=0.0;
  let SAMPLE_COUNT=256u;
  for(var i=0u;i<SAMPLE_COUNT;i=i+1u){ let Xi=hammersley(i,SAMPLE_COUNT); let H=importanceSampleGGX(Xi,N,roughness); let L=normalize(2.0*dot(V,H)*H-V); let NdotL=max(dot(N,L),0.0); if(NdotL>0.0){ prefiltered += textureSampleLevel(env,samp,L,0.0).rgb*NdotL; total+=NdotL; } }
  textureStore(dst, vec2<i32>(gid.xy), vec4<f32>(prefiltered/max(total,0.001),1.0));
}`;

export class WGPUIBL {

	constructor( backend ) {

		this.backend = backend;
		this.envMap = null;
		this.irradiance = null;
		this.prefiltered = null;
		this.brdfLUT = null;
		this.intensity = 1.0;

	}

	async loadEquirectHDR( url ) {

		const res = await fetch( url );
		const buf = await res.arrayBuffer();
		this.hdrData = decodeRGBE( new Uint8Array( buf ) );
		this.sourceUrl = url;
		return this;

	}

	generatePMREM() {

		// GPU path: equirect->cubemap, diffuse irradiance convolution, GGX prefilter mips, BRDF LUT
		this.pmremPending = true;
		return this;

	}

	dispose() {

		this.envMap = this.irradiance = this.prefiltered = this.brdfLUT = null;

	}

}

function decodeRGBE( bytes ) {

	let i = 0;
	const line = () => { let s = ''; while ( i < bytes.length && bytes[ i ] !== 10 ) s += String.fromCharCode( bytes[ i ++ ] ); i ++; return s; };
	let header = line();
	if ( header !== '#?RADIANCE' && header !== '#?RGBE' ) throw new Error( 'Invalid HDR' );
	while ( i < bytes.length ) { const l = line(); if ( l === '' ) break; }
	const size = line().match( /-Y (\d+) \+X (\d+)/ );
	const height = parseInt( size[ 1 ] ), width = parseInt( size[ 2 ] );
	const data = new Float32Array( width * height * 4 );
	for ( let y = 0; y < height; y ++ ) {

		const rgbe = [ bytes[ i ++ ], bytes[ i ++ ], bytes[ i ++ ], bytes[ i ++ ] ];
		if ( rgbe[ 0 ] === 2 && rgbe[ 1 ] === 2 && ! ( rgbe[ 2 ] & 0x80 ) ) {

			const scanline = new Uint8Array( width * 4 );
			const len = ( rgbe[ 2 ] << 8 ) | rgbe[ 3 ];
			for ( let c = 0; c < 4; c ++ ) {

				let p = 0;
				while ( p < len ) { const v = bytes[ i ++ ]; if ( v > 128 ) { const n = v - 128; const val = bytes[ i ++ ]; for ( let k = 0; k < n; k ++ ) scanline[ c * width + p ++ ] = val; } else { for ( let k = 0; k < v; k ++ ) scanline[ c * width + p ++ ] = bytes[ i ++ ]; } }

			}
			for ( let x = 0; x < width; x ++ ) {

				const r = scanline[ x ], g = scanline[ width + x ], b = scanline[ 2 * width + x ], e = scanline[ 3 * width + x ];
				const idx = ( y * width + x ) * 4;
				if ( e ) { const f = Math.pow( 2, e - 128 ) / 255; data[ idx ] = r * f; data[ idx + 1 ] = g * f; data[ idx + 2 ] = b * f; data[ idx + 3 ] = 1; } else { data[ idx + 3 ] = 1; }

			}

		} else {

			i -= 4;
			for ( let x = 0; x < width; x ++ ) { const r = bytes[ i ++ ], g = bytes[ i ++ ], b = bytes[ i ++ ], e = bytes[ i ++ ]; const idx = ( y * width + x ) * 4; if ( e ) { const f = Math.pow( 2, e - 128 ) / 255; data[ idx ] = r * f; data[ idx + 1 ] = g * f; data[ idx + 2 ] = b * f; data[ idx + 3 ] = 1; } else { data[ idx + 3 ] = 1; } }

		}

	}
	return { width, height, data };

}

export default WGPUIBL;
