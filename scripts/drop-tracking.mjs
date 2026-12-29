// Loses the right hand for a few frames, as hand tracking does in the middle of a pinch.
export default async function dropTracking({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const { interaction } = await import('/src/input/interaction-router.ts');
    const xr = window.FRAMEWORK_MCP_RUNTIME.world.renderer.xr;
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    // Patch the frames the app itself reads.
    let proto = null;
    const getFrame = xr.getFrame;
    xr.getFrame = function () {
      const frame = getFrame.call(xr);
      if (frame && !proto) for (proto = frame; !Object.hasOwn(proto, 'getPose');) proto = Object.getPrototypeOf(proto);
      return frame;
    };
    for (let i = 0; i < 100 && !proto; i++) await wait(20);
    xr.getFrame = getFrame;
    if (!proto) return { lost: false, reason: 'the app drew no frame' };
    const right = [...xr.getSession().inputSources].find((i) => i.handedness === 'right');
    const was = interaction.roomPointerActive;
    const real = proto.getPose;
    let lost = false;
    // Only the hand: the app's frame loop needs the head.
    proto.getPose = function (space, base) {
      return space === right.targetRaySpace || space === right.gripSpace ? null : real.call(this, space, base);
    };
    try {
      for (let i = 0; i < 100 && !lost; i++) {
        await wait(20);
        lost = was && !interaction.roomPointerActive;
      }
    } finally { proto.getPose = real; }
    return { lost };
  });
}
