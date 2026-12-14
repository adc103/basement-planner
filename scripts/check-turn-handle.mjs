// The selected box's turn handle and center in room meters, from the app's own plan maths.
export default async function checkTurnHandle({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const { appContext } = await import('/src/app/context.ts');
    const { volumeBounds, volumeRotatePoint } = await import('/src/core/handles.ts');
    const { planToWorld } = await import('/src/core/alignment.ts');
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const box = plan.fixtures.find((f) => f.shape === 'box' && !f.locked && f.category !== 'soffit');
    if (!box) return { error: 'no box' };
    const v = volumeBounds(plan, box.id, false);
    const h = volumeRotatePoint(v);
    const hw = planToWorld(transform, h), cw = planToWorld(transform, v);
    return { id: box.id, handle: { x: hw.x, y: h.z * 0.0254, z: hw.z }, center: { x: cw.x, z: cw.z }, yaw: v.yaw };
  });
}
