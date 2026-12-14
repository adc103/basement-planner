// The reference corner markers in the scene: whether they show, and which number is drawn as next.
export default async function checkAlignMarks({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const { planSpace } = await import('/src/app/plan-space.ts');
    let root = planSpace;
    while (root.parent) root = root.parent;
    const visible = (o) => {
      for (let n = o; n; n = n.parent) if (!n.visible) return false;
      return true;
    };
    const refs = root.getObjectByName('AlignReferences');
    const ring = (n) => root.getObjectByName('AlignReference' + n);
    const picked = root.getObjectByName('AlignPickedCorner');
    return {
      refs: !!refs && visible(refs),
      next: ring('1') && ring('2') ? (ring('1').scale.x > ring('2').scale.x ? 1 : 2) : 0,
      picked: !!picked && visible(picked),
    };
  });
}
