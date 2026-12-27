import { PanelReveal } from '../src/core/edit-motion';
import { RibbonStroke } from '../src/ui/ribbon-stroke';
import { Group, Vector3 } from '@iwsdk/core';
import { describe, expect, it } from 'vitest';
import { FloatingPanelMotionSystem, isPanelOutOfRange, PanelCompanion, placePanelInFront, WORKSPACE_PLACEMENT } from '../src/ui/spatial-panel';

describe('shared spatial panel placement', () => {
  it('centers an upright panel on head yaw even when the user looks down', () => {
    const head = new Group(), panel = new Group();
    const parent = new Group();
    parent.position.set(2, 0, -4);
    parent.rotation.y = 0.3;
    parent.add(panel);
    head.position.set(3, 1.6, 2);
    head.rotation.set(-0.7, Math.PI / 2, 0, 'YXZ');
    placePanelInFront(panel, head, { distance: 0.92, elevation: 0.04 });
    const p = panel.getWorldPosition(new Vector3());
    expect(p.x).toBeCloseTo(2.08);
    expect(p.y).toBeCloseTo(1.64);
    expect(p.z).toBeCloseTo(2);
    expect(panel.getWorldDirection(new Vector3()).x).toBeCloseTo(1);
    expect(isPanelOutOfRange(panel, head)).toBe(false);
    head.position.x += 3;
    expect(isPanelOutOfRange(panel, head)).toBe(true);
  });

  it('recognizes a panel outside the horizontal viewing cone', () => {
    const head = new Group(), panel = new Group();
    panel.position.set(1, 0, -0.2);
    expect(isPanelOutOfRange(panel, head)).toBe(true);
    panel.position.set(0, 0, -1.4);
    expect(isPanelOutOfRange(panel, head)).toBe(false);
  });
});

it('eases the authored panel scale on open and restores it when hidden',()=>{
 const object=new Group();object.visible=false;object.scale.setScalar(.085);
 const scale=object.scale.clone();
 const system=Object.assign(Object.create(FloatingPanelMotionSystem.prototype),{panels:[{object,scale,visible:false,held:false,reveal:new PanelReveal()}]});
 object.visible=true;system.update(.02);expect(object.scale.x).toBeGreaterThan(.085*.94);expect(object.scale.x).toBeLessThan(.085);
 system.update(.14);expect(object.scale.x).toBeCloseTo(.085);
 object.visible=false;system.update(.01);expect(object.scale.x).toBeCloseTo(.085);
 object.visible=true;system.update(0);expect(object.scale.x).toBeCloseTo(.085);
});

it('summons chat to the right of the raised left wrist while facing the viewer',()=>{
 const head=new Group(),panel=new Group();head.position.set(0,1.6,0);
 placePanelInFront(panel,head,WORKSPACE_PLACEMENT);
 expect(panel.position.x).toBeCloseTo(.42);expect(panel.position.z).toBeCloseTo(-.92);
 expect(panel.getWorldDirection(new Vector3()).x).toBeLessThan(0);
 expect(isPanelOutOfRange(panel,head)).toBe(false);
});

it('reveals complete segments from the object end without rewriting the connector', () => {
  const stroke = new RibbonStroke(4);
  try {
    stroke.append([new Vector3(), new Vector3(1, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0)], .006);
    stroke.finish();
    const { drawRange } = stroke.geometry;
    const full = drawRange.count;
    const positions = stroke.copyPositions();
    expect(full).toBeGreaterThan(0);
    stroke.revealFromEnd(.25);
    expect(drawRange.start).toBe(full / 2);
    expect(drawRange.count).toBe(full / 2);
    stroke.revealFromEnd(1);
    expect(drawRange.start).toBe(0);
    expect(drawRange.count).toBe(full);
    expect(stroke.copyPositions()).toEqual(positions);
  } finally {
    stroke.dispose();
  }
});

describe('a panel you walked away from', () => {
  const setup = () => {
    const head = new Group(), panel = new Group(), companion = new PanelCompanion();
    panel.position.set(0, 0, -.9);
    const stand = (seconds: number) => {
      let left = false;
      for (let t = 0; t < seconds; t += .05) left = companion.leftBehind(panel, head, .05) || left;
      return left;
    };
    return { head, panel, companion, stand };
  };
  it('is left behind once you stop, not while you walk', () => {
    const { head, panel, companion, stand } = setup();
    expect(stand(1)).toBe(false);
    for (let z = 0; z < 2; z += .05) {
      head.position.z = z;
      expect(companion.leftBehind(panel, head, .05)).toBe(false);
    }
    expect(stand(1)).toBe(true);
  });
  it('stays put for a small step or a turn of the head', () => {
    const { head, stand } = setup();
    stand(1);
    head.position.x = .6;
    head.rotation.y = Math.PI;
    expect(stand(2)).toBe(false);
  });
  it('stays where you pushed it until you walk', () => {
    const { panel, companion, stand } = setup();
    panel.position.z = -2.4;
    companion.reset();
    expect(stand(2)).toBe(false);
  });
});
