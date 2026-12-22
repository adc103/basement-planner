// Inspect the actual rendered meshes, rather than relying on selection flags.
export default async function checkSpatialPolish({ page, frame }) {
  return (frame ?? page).evaluate(async () => {
    const {appContext}=await import('/src/app/context.ts');
    const {readSceneBrightness}=await import('/src/app/workspace-preferences.ts');
    const { planSpace } = await import('/src/app/plan-space.ts');
    let root = planSpace;
    while (root.parent) root = root.parent;
    const read = name => {
      const node = root.getObjectByName(name);
      if (!node) return null;
      let visible = node.visible;
      for (let parent = node.parent; parent; parent = parent.parent) visible &&= parent.visible;
      return { visible, mesh: !!node.isMesh, vertices: node.geometry?.drawRange.count, firstVertex: node.geometry?.drawRange.start, tint: node.material?.color?.getHex?.(), position: node.position.toArray(), scale:node.scale.toArray(), renderOrder: node.renderOrder, frustumCulled: node.frustumCulled };
    };
    let messagesPadding;
    const photoThumbnails = [];
    root.traverse(node => {
      const props = node.properties?.peek?.();
      if (props?.id === 'ai-messages') messagesPadding = props.paddingBottom;
      if (node.name === 'AI photo thumbnail') photoThumbnails.push({ size:node.size?.peek(), texture:!!props?.src?.isTexture });
    });
    const handles=root.getObjectByName('SelectionHandles');
    const floor = root.getObjectByName('RoomFloorFinishes');
    return { planVisible: planSpace.visible, plannedWalls: read('PlannedWalls'),
      undoLabel: appContext().session.store.undoLabel, revision: appContext().session.store.plan.updatedAt,
      floorVisible: !!floor?.visible, floorMaterial: floor?.geometry.groups[0]?.materialIndex,
      savedRoomFloor: appContext().session.store.plan.rooms[0]?.finish, sceneBrightness:readSceneBrightness(), handles:handles?.children.map(h=>h.position.toArray())??[], cutouts:appContext().session.store.plan.cutouts.map(c=>({id:c.id,points:c.points})), floorFinish:appContext().session.store.plan.settings.defaultFloorFinish, messagesPadding, photoThumbnails, viewfinder: read('AI camera viewfinder'), aperture:read('Camera focus corners'),sweep:read('Camera scan sweep'),badge:read('Camera measurement status'),apertureDraws:root.getObjectByName('Camera focus corners')?.userData.draws??0, liveCamera:read('AI live full camera frame'), leader: read('InspectorLeader'), anchor: read('InspectorLeaderAnchor'), reticle: read('AI mark reticle'),
      roomOutline: read('RoomTargetOutline'), roomNames: appContext().session.store.plan.rooms.map(r => r.name),
      ruler: read('EditRuler'), alignment: read('FurnitureAlignment'), floorPreview: read('FloorPlacementPreview'),
      floorGuide: read('FloorWallGuide'), previewYaw: root.getObjectByName('FloorPlacementPreview')?.rotation.y,
      hover: read('FixtureHoverOutline'), selected: read('FixtureSelectionOutline'), pointer: read('EditSnapSurfaceDot'), hintToast: read('HintToast'), wallCursor: read('WallsCursor') };
  });
}
