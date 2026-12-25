import * as T from 'three'

/** 只变更服装的染色。骨骼权重用于排除脸、手、脚与单独的头发材质。 */
const tones=[
  0xffffff,0x679bc2,0xa0aba6,0xc57865,0x4c8383,0xe6c79d,0x465a80,0xa27d9d,0x809963,
]
const wardrobe=new WeakMap<T.MeshLambertMaterial,T.MeshLambertMaterial[]>()

function garment(mesh:T.SkinnedMesh){
  const g=mesh.geometry
  if(g.hasAttribute('clothWeight'))return
  const indices=g.getAttribute('skinIndex')
  const weights=g.getAttribute('skinWeight')
  const strengths=mesh.skeleton.bones.map(b=>{
    if(/Spine|Clavicle|UpperArm/.test(b.name))return 1
    if(/Forearm/.test(b.name))return .87
    if(/Pelvis/.test(b.name))return .36
    return 0
  })
  const values=new Float32Array(indices.count)
  for(let i=0;i<indices.count;i++){
    for(let k=0;k<4;k++){
      const bone=indices.getComponent(i,k)
      values[i]+=weights.getComponent(i,k)*strengths[bone]
    }
  }
  g.setAttribute('clothWeight',new T.BufferAttribute(values,1))
}

export function outfit(mesh:T.SkinnedMesh,seed:number){
  const variant=seed%tones.length
  if(!variant)return
  garment(mesh)
  const plain=mesh.material as T.MeshLambertMaterial
  let choices=wardrobe.get(plain)
  if(!choices)wardrobe.set(plain,choices=[])
  if(!choices[variant]){
    const coat=plain.clone()
    const tint=new T.Color(tones[variant])
    coat.onBeforeCompile=shader=>{
      shader.uniforms.fabric={value:tint}
      shader.vertexShader=`attribute float clothWeight;
        varying float fabricWeight;\n`+shader.vertexShader.replace('#include <begin_vertex>',`
          #include <begin_vertex>
          fabricWeight=clothWeight;`)
      shader.fragmentShader=`uniform vec3 fabric;
        varying float fabricWeight;\n`+shader.fragmentShader.replace('#include <map_fragment>',`
          #include <map_fragment>
          vec3 original=diffuseColor.rgb;
          float red=original.r-original.g;
          float skin=smoothstep(.04,.19,red/max(.014,original.r))*smoothstep(-.01,.021,original.g-original.b);
          float cloth=smoothstep(.17,.79,fabricWeight)*(1.-skin);
          float luminance=dot(original,vec3(.21,.72,.07));
          vec3 weave=mix(original,vec3(luminance),.85);
          vec3 dyed=weave*(.19+1.6*fabric)+fabric*sqrt(luminance)*.097;
          diffuseColor.rgb=mix(original,dyed,.79*cloth);`)
    }
    coat.customProgramCacheKey=()=> 'commuter-garment-1'
    choices[variant]=coat
  }
  mesh.material=choices[variant]
}
