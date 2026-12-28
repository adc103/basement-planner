// An island, a couch and a cabinet in a row, the first time; then what finishes their parts wear.
export default async function seedFurniture({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const { appContext } = await import('/src/app/context.ts');
    const { objectPreset, objectPresetDimensions } = await import('/src/core/fixtures.ts');
    const { placeFixture } = await import('/src/core/ops.ts');
    const { store } = appContext().session;
    if (!store.plan.fixtures.some((f) => f.id === 'isle'))
      store.edit('Seed furniture', (d) => {
        for (const [id, x, as] of [['island', 0, 'isle'], ['couch', -86, 'sofa'], ['base-cabinet', 62, 'cab']]) {
          const p = objectPreset(id);
          placeFixture(d, { ...objectPresetDimensions(d.settings, p), kind: 'new', shape: 'box', category: p.category, label: p.label, assetId: id, x, y: -100, z: 0, yaw: 0, attachment: { kind: 'floor' } }, as);
        }
      });
    return Object.fromEntries(store.plan.fixtures.map((f) => [f.id, f.partMaterials]));
  });
}
