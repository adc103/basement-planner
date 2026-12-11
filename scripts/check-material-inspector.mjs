// The material library is plan data, not ECS scalar state. Seed only the selected
// wall's reusable definition, then let real XR controls perform the edits.
export default async function checkMaterialInspector({page,frame}){
 const action=process.env.BP_MATERIAL_ACTION,id=process.env.BP_MATERIAL_WALL;
 return (frame??page).evaluate(async({action,id})=>{
  const {appContext}=await import('/src/app/context.ts');
  const {planSpace}=await import('/src/app/plan-space.ts');
  const {CustomMaterialSchema}=await import('/src/core/materials.ts');
  const {store}=appContext().session;
  if(action==='seed')store.edit('Seed inspector custom finish',d=>{
   const wall=d.walls.find(w=>w.id===id);if(!wall)throw Error('No selected wall');
   d.materials['inspector-tile']=CustomMaterialSchema.parse({name:'Sage Subway Tile',pattern:'tile',baseColor:'#92a78e',tileWidthIn:6,tileHeightIn:3,groutColor:'#e2e1d9'});wall.materialId='inspector-tile';
  });
  const wall=store.plan.walls.find(w=>w.id===id),material=store.plan.materials['inspector-tile'],mesh=planSpace.getObjectByName('CustomWallMaterial:'+id);
  return {name:material?.name,rotation:material?.rotationDeg,materialId:wall?.materialId,rendered:!!mesh?.material?.map};
 },{action,id});
}
