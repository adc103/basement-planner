// Seed a real fixture (plan data, not a scalar ECS field); actual XR input
// performs all hide, resize, mode, toggle and restore actions.
export default async function checkHiddenRegion({page,frame}){
 const action=process.env.BP_HIDDEN_ACTION;
 return (frame??page).evaluate(async action=>{
  const {appContext}=await import('/src/app/context.ts');
  const {planSpace}=await import('/src/app/plan-space.ts');
  const {FixtureSchema}=await import('/src/core/plan.ts');
  const {store}=appContext().session;
  if(action==='seed')store.edit('Seed real couch',d=>d.fixtures.push(FixtureSchema.parse({id:'hidden-test-couch',label:'Couch',kind:'real',shape:'box',category:'couch',x:60,y:-120,z:0,width:36,depth:24,height:30,yaw:0,attachment:{kind:'floor'}})));
  if(action==='new-sofa')store.edit('Seed planned sofa',d=>d.fixtures.push(FixtureSchema.parse({id:'hidden-test-sofa',label:'New sofa',kind:'new',shape:'box',category:'couch',x:60,y:-120,z:0,width:30,depth:20,height:26,yaw:0,attachment:{kind:'floor'}})));
  if(action==='remove-sofa')store.edit('Remove planned sofa',d=>{d.fixtures=d.fixtures.filter(f=>f.id!=='hidden-test-sofa');});
  const r = store.plan.hiddenRegions.find(r => action === 'manual' ? !r.fixtureId : r.fixtureId === 'hidden-test-couch');
  const mask=r&&planSpace.getObjectByName('HiddenRegionMask:'+r.id),border=r&&planSpace.getObjectByName('HiddenRegionSafety:'+r.id);
  return {...r,mask:!!mask?.visible,maskHeight:mask?.scale.y,border:!!border?.visible,fixture:store.plan.fixtures.some(f=>f.id==='hidden-test-couch')};
 },action);
}
