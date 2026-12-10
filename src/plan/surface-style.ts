/**
 * Shared render layers. The reveal stencil/depth sequence MUST stay ahead of
 * ordinary geometry; opaque and transparent lists still sort separately.
 * Equal values intentionally share a layer (e.g. wall and ceiling fills).
 */
export const RENDER_ORDER = {
  revealWalls:-101, revealMask:-100, revealBackdrop:-99.5, revealSplats:-99, revealJambs:-98.5, revealPlug:-98,
  scanWalls:-12, floor:-11, ceilingPaint:-11, walls:-10, ceilings:-10, fixtureFill:-10,
  wallEdges:-9, ceilingEdges:-9, removedWalls:-9, ghostOutlineDepth:-8, cutoutEdges:-7, proposalHighlight:-6,
  staticLabel:-5, fixture:0, wallItem:0, doorPreview:5,
  scanGuide:18, inspectorLeader:19, wallGuide:19, selection:20, wallCursor:20, alignCursor:20,
  snapGuides:21, snapCursor:22, cutoutGuide:22, heldRibbon:23, heldDot:24, measureLine:24,
  surfaceReticle:25, cameraViewfinder:25, planWallReticle:26, dimensionHud:26,
} as const;
export const CUTAWAY_HEIGHT_IN=36;
const styles = {
  ghostXR: {ghost:true, plannedOpacity:.16, plannedDepthWrite:false, plannedTransparent:true, cutawayHeight:null, realFill:false, realOverlay:true, ceilingOpacity:.22, ceilingsVisible:true, fixtureOpacity:1,fixtureDepthWrite:true},
  ghostFlat: {ghost:true, plannedOpacity:.16, plannedDepthWrite:false, plannedTransparent:true, cutawayHeight:null, realFill:true, realOverlay:true, ceilingOpacity:.22, ceilingsVisible:true, fixtureOpacity:1,fixtureDepthWrite:true},
  cutawayXR: {ghost:false, plannedOpacity:1,plannedDepthWrite:true,plannedTransparent:false,cutawayHeight:CUTAWAY_HEIGHT_IN,realFill:false,realOverlay:true,ceilingOpacity:1,ceilingsVisible:false,fixtureOpacity:1,fixtureDepthWrite:true},
  cutawayFlat: {ghost:false, plannedOpacity:1,plannedDepthWrite:true,plannedTransparent:false,cutawayHeight:CUTAWAY_HEIGHT_IN,realFill:true,realOverlay:true,ceilingOpacity:1,ceilingsVisible:false,fixtureOpacity:1,fixtureDepthWrite:true},
  solidXR: {ghost:false, plannedOpacity:1,plannedDepthWrite:true,plannedTransparent:false,cutawayHeight:null,realFill:false,realOverlay:true,ceilingOpacity:1,ceilingsVisible:true,fixtureOpacity:1,fixtureDepthWrite:true},
  solidFlat: {ghost:false, plannedOpacity:1,plannedDepthWrite:true,plannedTransparent:false,cutawayHeight:null,realFill:true,realOverlay:true,ceilingOpacity:1,ceilingsVisible:true,fixtureOpacity:1,fixtureDepthWrite:true},
} as const;

export function resolveDisplayStyle(display:string,inXR:boolean) {
  return display==='ghost' ? (inXR?styles.ghostXR:styles.ghostFlat)
    : display==='cutaway' ? (inXR?styles.cutawayXR:styles.cutawayFlat) : (inXR?styles.solidXR:styles.solidFlat);
}
export function displayedWallHeight(style:ReturnType<typeof resolveDisplayStyle>,height:number,real:boolean):number {
  return style.cutawayHeight!==null && !(real&&!style.realFill) ? Math.min(height,style.cutawayHeight) : height;
}
