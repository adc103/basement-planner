// Observe the actual rendered groups independently of the input router.
export default async function checkEditFocus({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const { planSpace } = await import('/src/app/plan-space.ts');
    let root = planSpace;
    while (root.parent) root = root.parent;
    const handles = root.getObjectByName('SelectionHandles');
    const leader = root.getObjectByName('InspectorLeader');
    if (!handles || !leader) throw new Error('Missing selection visuals');
    return { handles: handles.visible && handles.children.length > 0, leader: leader.visible };
  });
}
