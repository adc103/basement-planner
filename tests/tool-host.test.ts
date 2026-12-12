import { describe, expect, it, vi } from 'vitest';
import { Tool } from '../src/app-state-component';
import { resolveToolMode, ToolLifecycle, type SpatialTool, type ToolContext, type ToolMode } from '../src/tools/tool-host';

describe('ToolHost lifecycle', () => {
  it('exits before entering, clears the HUD, and tears down each tool exactly once', () => {
    const calls:string[]=[];
    const ctx={app:{},tool:Tool.None,mode:'inactive',dimensionHud:{clearFrom:vi.fn(()=>calls.push('clear'))}} as unknown as ToolContext;
    const host=new ToolLifecycle(ctx);
    const tools=new Map<ToolMode, SpatialTool>();
    for (const mode of ['walls','workspace-mark','select','cutout'] as const) {
      let active=false;
      tools.set(mode,{id:mode,onEnter:()=>{expect(active).toBe(false);active=true;calls.push('enter '+mode);},
        onExit:c=>{expect(active).toBe(true);expect(c.mode).toBe(mode);active=false;calls.push('exit '+mode);},
        onUpdate:()=>{expect(active).toBe(true);calls.push('update '+mode);}});
    }
    const step=(mode:ToolMode,tool=Tool.None as ToolContext['tool'])=>host.step(ctx.app,mode,tool,tools.get(mode),1/90);
    step('walls',Tool.Walls);step('walls',Tool.Walls);
    step('workspace-mark',Tool.Workspace);step('select',Tool.Select);step('cutout',Tool.Cutout);step('inactive');step('inactive');
    expect(calls).toEqual(['clear','enter walls','update walls','update walls','exit walls','clear','enter workspace-mark','update workspace-mark','exit workspace-mark','clear','enter select','update select','exit select','clear','enter cutout','update cutout','exit cutout','clear']);
  });
  it('resolves modal, readiness, XR and tool precedence',()=>{
    expect(resolveToolMode(true,true,Tool.Workspace,true,true)).toBe('workspace-camera');
    expect(resolveToolMode(true,true,Tool.Workspace,true,false)).toBe('workspace-mark');
    expect(resolveToolMode(true,true,Tool.Workspace,false,false)).toBe('select');
    expect(resolveToolMode(true,true,Tool.Workspace,false,false,true)).toBe('select');
    expect(resolveToolMode(true,true,Tool.Workspace,true,false,true)).toBe('workspace-mark');
    expect(resolveToolMode(true,true,Tool.Workspace,false,true,true)).toBe('workspace-camera');
    expect(resolveToolMode(true,true,Tool.HideArea,false,false)).toBe('hide-area');
    expect(resolveToolMode(true,false,Tool.Walls,false,false)).toBe('inactive');
    expect(resolveToolMode(false,true,Tool.Walls,false,false)).toBe('inactive');
    expect(resolveToolMode(true,true,Tool.FixtureBox,false,false)).toBe('real-surface');
    expect(resolveToolMode(true,true,Tool.Measure,false,false)).toBe('measure');
  });
});

it('quiet mode has no selection tools or hover HUD',()=>{
  expect(resolveToolMode(true,true,Tool.None,false,false)).toBe('inactive');
  expect(resolveToolMode(true,true,Tool.Select,false,false)).toBe('select');
});
