import {
	BufferGeometry,
	Float32BufferAttribute,
	Vector3
} from 'three';

const _vA = new Vector3();
const _vB = new Vector3();
const _vC = new Vector3();
const _mAB = new Vector3();
const _mBC = new Vector3();
const _mCA = new Vector3();

/**
 * Pretessellates and adaptively subdivides `BufferGeometry` triangles based on
 * edge-length thresholds for displacement and LOD generation.
 *
 * @three_import import { AdaptiveTessellation } from 'three/addons/utils/AdaptiveTessellation.js';
 */
class AdaptiveTessellation {

	/**
	 * Subdivides triangles in `geometry` whose longest edge exceeds `maxEdgeLength`,
	 * up to `maxIterations` passes.
	 *
	 * @param {BufferGeometry} geometry - Source geometry.
	 * @param {Object} [options={}] - Tessellation options.
	 * @param {number} [options.maxEdgeLength=0.5] - Maximum allowed triangle edge length.
	 * @param {number} [options.maxIterations=3] - Maximum subdivision passes.
	 * @return {BufferGeometry} New subdivided non-indexed `BufferGeometry`.
	 */
	static subdivide( geometry, options = {} ) {

		const maxEdgeLength = options.maxEdgeLength !== undefined ? options.maxEdgeLength : 0.5;
		const maxIterations = options.maxIterations !== undefined ? options.maxIterations : 3;
		const maxEdgeSq = maxEdgeLength * maxEdgeLength;

		let working = geometry.index ? geometry.toNonIndexed() : geometry.clone();

		for ( let iter = 0; iter < maxIterations; iter ++ ) {

			const posAttr = working.getAttribute( 'position' );
			const uvAttr = working.getAttribute( 'uv' );
			const normalAttr = working.getAttribute( 'normal' );

			const newPos = [];
			const newUv = uvAttr ? [] : null;
			const newNormal = normalAttr ? [] : null;
			let subdivided = false;

			for ( let i = 0; i < posAttr.count; i += 3 ) {

				_vA.fromBufferAttribute( posAttr, i );
				_vB.fromBufferAttribute( posAttr, i + 1 );
				_vC.fromBufferAttribute( posAttr, i + 2 );

				const dAB = _vA.distanceToSquared( _vB );
				const dBC = _vB.distanceToSquared( _vC );
				const dCA = _vC.distanceToSquared( _vA );

				if ( dAB <= maxEdgeSq && dBC <= maxEdgeSq && dCA <= maxEdgeSq ) {

					newPos.push( _vA.x, _vA.y, _vA.z, _vB.x, _vB.y, _vB.z, _vC.x, _vC.y, _vC.z );

					if ( newUv ) {

						for ( let k = 0; k < 3; k ++ ) newUv.push( uvAttr.getX( i + k ), uvAttr.getY( i + k ) );

					}

					if ( newNormal ) {

						for ( let k = 0; k < 3; k ++ ) newNormal.push( normalAttr.getX( i + k ), normalAttr.getY( i + k ), normalAttr.getZ( i + k ) );

					}

					continue;

				}

				subdivided = true;

				_mAB.addVectors( _vA, _vB ).multiplyScalar( 0.5 );
				_mBC.addVectors( _vB, _vC ).multiplyScalar( 0.5 );
				_mCA.addVectors( _vC, _vA ).multiplyScalar( 0.5 );

				// 4-way midpoint split: (A, mAB, mCA), (mAB, B, mBC), (mCA, mBC, C), (mAB, mBC, mCA)
				newPos.push(
					_vA.x, _vA.y, _vA.z, _mAB.x, _mAB.y, _mAB.z, _mCA.x, _mCA.y, _mCA.z,
					_mAB.x, _mAB.y, _mAB.z, _vB.x, _vB.y, _vB.z, _mBC.x, _mBC.y, _mBC.z,
					_mCA.x, _mCA.y, _mCA.z, _mBC.x, _mBC.y, _mBC.z, _vC.x, _vC.y, _vC.z,
					_mAB.x, _mAB.y, _mAB.z, _mBC.x, _mBC.y, _mBC.z, _mCA.x, _mCA.y, _mCA.z
				);

				if ( newUv ) {

					const uA = uvAttr.getX( i ), vA = uvAttr.getY( i );
					const uB = uvAttr.getX( i + 1 ), vB = uvAttr.getY( i + 1 );
					const uC = uvAttr.getX( i + 2 ), vC = uvAttr.getY( i + 2 );
					const umAB = ( uA + uB ) * 0.5, vmAB = ( vA + vB ) * 0.5;
					const umBC = ( uB + uC ) * 0.5, vmBC = ( vB + vC ) * 0.5;
					const umCA = ( uC + uA ) * 0.5, vmCA = ( vC + vA ) * 0.5;

					newUv.push(
						uA, vA, umAB, vmAB, umCA, vmCA,
						umAB, vmAB, uB, vB, umBC, vmBC,
						umCA, vmCA, umBC, vmBC, uC, vC,
						umAB, vmAB, umBC, vmBC, umCA, vmCA
					);

				}

				if ( newNormal ) {

					const nAx = normalAttr.getX( i ), nAy = normalAttr.getY( i ), nAz = normalAttr.getZ( i );
					const nBx = normalAttr.getX( i + 1 ), nBy = normalAttr.getY( i + 1 ), nBz = normalAttr.getZ( i + 1 );
					const nCx = normalAttr.getX( i + 2 ), nCy = normalAttr.getY( i + 2 ), nCz = normalAttr.getZ( i + 2 );
					const nmABx = ( nAx + nBx ) * 0.5, nmABy = ( nAy + nBy ) * 0.5, nmABz = ( nAz + nBz ) * 0.5;
					const nmBCx = ( nBx + nCx ) * 0.5, nmBCy = ( nBy + nCy ) * 0.5, nmBCz = ( nBz + nCz ) * 0.5;
					const nmCAx = ( nCx + nAx ) * 0.5, nmCAy = ( nCy + nAy ) * 0.5, nmCAz = ( nCz + nAz ) * 0.5;

					newNormal.push(
						nAx, nAy, nAz, nmABx, nmABy, nmABz, nmCAx, nmCAy, nmCAz,
						nmABx, nmABy, nmABz, nBx, nBy, nBz, nmBCx, nmBCy, nmBCz,
						nmCAx, nmCAy, nmCAz, nmBCx, nmBCy, nmBCz, nCx, nCy, nCz,
						nmABx, nmABy, nmABz, nmBCx, nmBCy, nmBCz, nmCAx, nmCAy, nmCAz
					);

				}

			}

			const next = new BufferGeometry();
			next.setAttribute( 'position', new Float32BufferAttribute( newPos, 3 ) );
			if ( newUv ) next.setAttribute( 'uv', new Float32BufferAttribute( newUv, 2 ) );
			if ( newNormal ) next.setAttribute( 'normal', new Float32BufferAttribute( newNormal, 3 ) );

			working.dispose();
			working = next;

			if ( ! subdivided ) break;

		}

		working.computeBoundingSphere();
		return working;

	}

}

export { AdaptiveTessellation };
