// The selection's orbs as drawn: kind and room position of each (see setHandles in edit-tools).
export default async function checkHandles({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const { planSpace } = await import('/src/app/plan-space.ts');
    let root = planSpace;
    while (root.parent) root = root.parent;
    const group = root.getObjectByName('SelectionHandles');
    if (!group) return [];
    group.updateMatrixWorld(true);
    return group.children.map((m) => {
      const p = m.getWorldPosition(m.position.clone());
      return { kind: String(m.name).replace(/^Handle:/, ''), x: p.x, y: p.y, z: p.z };
    });
  });
}
