export function disposeSceneResources(roots) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  const skeletons = new Set();
  for (const root of roots) {
    root.traverse(object => {
      if (object.geometry) geometries.add(object.geometry);
      if (object.material) {
        for (const material of [].concat(object.material)) materials.add(material);
      }
      if (object.skeleton) skeletons.add(object.skeleton);
      object.shadow?.dispose();
    });
  }
  for (const material of materials) {
    const uniforms = Object.values(material.uniforms ?? {}).map(uniform => uniform.value);
    for (const value of [...Object.values(material), ...uniforms]) {
      if (value?.isTexture) textures.add(value);
    }
    material.dispose();
  }
  const images = new Set();
  for (const texture of textures) {
    if (typeof texture.source?.data?.close === "function") images.add(texture.source.data);
    texture.dispose();
  }
  for (const image of images) image.close();
  for (const geometry of geometries) geometry.dispose();
  for (const skeleton of skeletons) skeleton.dispose();
}
