// Verify a real floating confirmation while the wrist is physically lowered.
// Publish and observe inside one browser call so CLI startup cannot expire it.
export default async function checkHintToast({page, frame}) {
  return (frame ?? page).evaluate(async () => {
    const { planSpace } = await import('/src/app/plan-space.ts');
    const { statusBus } = await import('/src/app/status-bus.ts');
    let root = planSpace;
    while (root.parent) root = root.parent;
    const toast = root.getObjectByName('HintToast');
    if (!toast) return { visible: false, reason: 'HintToast not found' };
    const isVisible = () => {
      for (let node = toast; node; node = node.parent) if (!node.visible) return false;
      return true;
    };
    const beforeVisible=isVisible();
    const message = 'Measure hint confirmation';
    statusBus.confirm(message, performance.now());
    const end = performance.now() + 2500;
    do {
      const status = statusBus.resolve(performance.now());
      if (isVisible() && status === message) return {visible: true, status,beforeVisible};
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (performance.now() < end);
    return {visible: false, status:statusBus.resolve(performance.now()), meshVisible:isVisible()};
  });
}
