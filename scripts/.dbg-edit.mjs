export default async function ({ page, frame }) { return (frame ?? page).evaluate(async () => {
  const { EditToolsSystem } = await import('/src/tools/edit-tools.ts');
  const world = globalThis.FRAMEWORK_MCP_RUNTIME?.world;
  const sys = world?.getSystem(EditToolsSystem);
  if (!sys) return { error: 'no system', hasRuntime: !!globalThis.FRAMEWORK_MCP_RUNTIME };
  return { hover: sys.hoverHandle?.kind ?? null, handles: sys.handles.map(h => h.kind), drag: sys.drag?.kind ?? null, gripDragging: sys.gripDragging, ray: sys.ray };
}); }
