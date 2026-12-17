export const HIZ_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dstSize = textureDimensions(dst);
  if(gid.x>=dstSize.x || gid.y>=dstSize.y){ return; }
  let srcSize = textureDimensions(src);
  let base = vec2<i32>(gid.xy)*2;
  var d = 0.0;
  for(var y=0;y<2;y++){ for(var x=0;x<2;x++){
    let c = clamp(base+vec2<i32>(x,y), vec2<i32>(0), vec2<i32>(srcSize)-1);
    d = max(d, textureLoad(src,c,0).r);
  }}
  textureStore(dst, vec2<i32>(gid.xy), vec4<f32>(d,0.0,0.0,0.0));
}
`;

export default { HIZ_WGSL };
