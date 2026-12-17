/**
 * PBR material system extensions for FourJS.
 * glTF PBR extensions: clearcoat, sheen, transmission, volume, IOR, iridescence.
 */
export const PBR_EXTENSIONS = [
	'clearcoat', 'sheen', 'transmission', 'volume', 'ior', 'iridescence', 'specular', 'emissiveStrength'
];

export function normalizePBRMaterial( mat = {} ) {

	return {
		baseColor: mat.baseColor ?? [ 1, 1, 1, 1 ],
		metallic: clamp01( mat.metallic ?? 0 ),
		roughness: clamp01( mat.roughness ?? 1 ),
		normalScale: mat.normalScale ?? 1,
		aoStrength: clamp01( mat.aoStrength ?? 1 ),
		emissive: mat.emissive ?? [ 0, 0, 0 ],
		emissiveStrength: Math.max( 0, mat.emissiveStrength ?? 1 ),
		clearcoat: clamp01( mat.clearcoat ?? 0 ),
		clearcoatRoughness: clamp01( mat.clearcoatRoughness ?? 0 ),
		sheenColor: mat.sheenColor ?? [ 0, 0, 0 ],
		sheenRoughness: clamp01( mat.sheenRoughness ?? 0 ),
		transmission: clamp01( mat.transmission ?? 0 ),
		ior: mat.ior ?? 1.5,
		thickness: Math.max( 0, mat.thickness ?? 0 ),
		attenuationColor: mat.attenuationColor ?? [ 1, 1, 1 ],
		attenuationDistance: mat.attenuationDistance ?? Infinity
	};

}

function clamp01( v ) { return Math.min( 1, Math.max( 0, v ) ); }

export function validateAlbedo( srgb ) {

	const max = Math.max( srgb[ 0 ], srgb[ 1 ], srgb[ 2 ] );
	const min = Math.min( srgb[ 0 ], srgb[ 1 ], srgb[ 2 ] );
	const warnings = [];
	if ( max < 0.03 ) warnings.push( 'albedo too dark' );
	if ( max > 0.95 && min > 0.9 ) warnings.push( 'albedo too bright for most dielectrics' );
	return { ok: warnings.length === 0, warnings };

}

export const CLEARCOAT_WGSL = /* wgsl */`
fn clearcoatLobe(N:vec3<f32>,V:vec3<f32>,L:vec3<f32>,strength:f32,roughness:f32)->f32{
  if(strength<=0.0){return 0.0;}
  let H=normalize(V+L); let r=max(0.07,roughness); let a=r*r; let a2=a*a;
  let NdotH=max(dot(N,H),0.0); let d=NdotH*NdotH*(a2-1.0)+1.0;
  let D=a2/(3.14159265*d*d+0.0001);
  return D*strength*0.25;
}`;

export const TRANSMISSION_WGSL = /* wgsl */`
fn transmissionBTDF(baseColor:vec3<f32>, transmission:f32, thickness:f32, ior:f32, attenuationColor:vec3<f32>, attenuationDist:f32)->vec3<f32>{
  if(transmission<=0.0){ return vec3<f32>(0.0); }
  let atten = select(vec3<f32>(1.0), exp(-log(max(attenuationColor,vec3<f32>(0.001))) * max(thickness,0.0)/max(attenuationDist,0.001)), attenuationDist < 1000000.0);
  return baseColor * atten * transmission;
}`;

export default { PBR_EXTENSIONS, normalizePBRMaterial, validateAlbedo, CLEARCOAT_WGSL, TRANSMISSION_WGSL };
