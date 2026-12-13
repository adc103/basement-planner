// Read the committed plan without changing it. Anchor messages can replace
// the undo toast, so verify the actual restored geometry and opening IDs.
export default async function checkStartOverPlan({page,frame}){
  return (frame??page).evaluate(async()=>{
    const {appContext}=await import('/src/app/context.ts');
    const plan=appContext().session.store.plan;
    return {walls:plan.walls,nodes:plan.nodes,openings:plan.openings,cutouts:plan.cutouts};
  });
}
