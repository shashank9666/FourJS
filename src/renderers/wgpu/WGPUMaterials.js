/**
 * PBR material system extensions for FourJS.
 * Tracks glTF PBR extensions: clearcoat, sheen, transmission, volume, IOR, iridescence.
 */
export const PBR_EXTENSIONS = [
	'clearcoat', 'sheen', 'transmission', 'volume', 'ior', 'iridescence', 'specular', 'emissiveStrength'
];

export function normalizePBRMaterial( mat = {} ) {

	return {
		baseColor: mat.baseColor ?? [ 1, 1, 1, 1 ],
		metallic: mat.metallic ?? 0,
		roughness: mat.roughness ?? 1,
		normalScale: mat.normalScale ?? 1,
		aoStrength: mat.aoStrength ?? 1,
		emissive: mat.emissive ?? [ 0, 0, 0 ],
		emissiveStrength: mat.emissiveStrength ?? 1,
		clearcoat: mat.clearcoat ?? 0,
		clearcoatRoughness: mat.clearcoatRoughness ?? 0,
		sheenColor: mat.sheenColor ?? [ 0, 0, 0 ],
		sheenRoughness: mat.sheenRoughness ?? 0,
		transmission: mat.transmission ?? 0,
		ior: mat.ior ?? 1.5,
		thickness: mat.thickness ?? 0
	};

}

export default { PBR_EXTENSIONS, normalizePBRMaterial };
