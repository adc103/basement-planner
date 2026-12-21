export default async function seedLayoutVariant({page, frame}) {
  return (frame ?? page).evaluate(async () => {
    const { appContext } = await import('/src/app/context.ts');
    const { session } = appContext();
    if (!session.readLayoutVariants().list.some(item => item.name === 'Headset test layout'))
      session.savePlanAsVariant({...session.store.plan, name: 'Headset test layout'}, 'Headset test layout');
    return {count:session.readLayoutVariants().list.length, name:session.store.plan.name, shown:session.displayPlan.name, active:session.readLayoutVariants().active, undo:session.store.undoLabel};
  });
}
