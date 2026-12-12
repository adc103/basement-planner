// Inspect the actual SDK-selected target consumed by both the router and
// compositor. No simulated or secondary raycast is used.
export default async function checkPanelPointer({page,frame}){
  return (frame??page).evaluate(async()=>{
    const {panelPointers}=await import('/src/input/panel-pointer.ts');
    const hit=panelPointers.hits.right,ancestors=[];
    for(let node=hit.target;node;node=node.parent){
      const id=node.properties?.peek?.()?.id;
      if(id)ancestors.push(id);
      if(node.name)ancestors.push(node.name);
      if(node===hit.owner?.root)break;
    }
    return {panel:hit.owner?.id??null,kind:hit.kind,point:hit.owner?hit.localPoint.toArray():null,ancestors};
  });
}
