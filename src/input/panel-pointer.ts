import { Vector3, type Entity, type Object3D } from '@iwsdk/core';

export type PanelHand = 'left' | 'right';
export const PANEL_HANDS: readonly PanelHand[] = ['right', 'left'];
export const PANEL_IDS = [
  'workspace',
  'keyboard',
  'settings',
  'inspector',
  'keypad',
  'menu',
  'scan-panel',
  'spatial-surface',
  'welcome-panel',
] as const;
export type PanelId = (typeof PANEL_IDS)[number];

interface NativeHit {
  object: Object3D;
  pointOnFace: Vector3;
  distance: number;
}
interface NativePointer {
  getIntersection(): NativeHit | null | undefined;
}
interface MultiPointer {
  getActiveKind(): string | null;
  getActivePointer(): NativePointer | null;
  getPointer(kind: 'ray'): NativePointer;
}
export type PanelPointers = Partial<Record<PanelHand, MultiPointer>>;
interface PanelOwner {
  id: PanelId;
  entity: Entity;
  root: Object3D;
}
export interface PanelPointerHit {
  owner: PanelOwner | null;
  target: Object3D | null;
  kind: 'ray' | 'touch' | null;
  /** Panel-local point, so a moving panel and its cursor remain aligned. */
  localPoint: Vector3;
  distance: number;
}
function hit(): PanelPointerHit {
  return { owner: null, target: null, kind: null, localPoint: new Vector3(), distance: 0 };
}

/** One authoritative panel hit per hand, taken from IWSDK's accepted pointer
 * event intersection. UIKit renderless buttons/labels may have Object3D.visible
 * false while their semantic isVisible signal is true. The SDK has already
 * applied its semantic visibility filter. Never raycast or filter those
 * targets a second time using Three's render visibility. */
export class PanelPointerState {
  private readonly owners = new Map<Object3D, PanelOwner>();
  readonly hits: Record<PanelHand, PanelPointerHit> = { left: hit(), right: hit() };

  register(id: PanelId, entity: Entity): void {
    if (entity.object3D) this.owners.set(entity.object3D, { id, entity, root: entity.object3D });
  }
  clear(): void {
    this.owners.clear();
    this.sample(undefined, false);
  }

  private owner(target: Object3D | null | undefined): PanelOwner | null {
    for (let object = target; object; object = object.parent) {
      const owner = this.owners.get(object);
      if (owner) return owner.root.visible ? owner : null;
    }
    return null;
  }

  sample(pointers: PanelPointers | undefined, visible: boolean): void {
    for (const hand of PANEL_HANDS) {
      const out = this.hits[hand];
      out.owner = null;
      out.target = null;
      out.kind = null;
      if (!visible) continue;
      const pointer = pointers?.[hand],
        kind = pointer?.getActiveKind();
      if (kind !== 'ray' && kind !== 'touch') continue;
      const intersection = pointer?.getActivePointer()?.getIntersection();
      if (!intersection?.pointOnFace || !Number.isFinite(intersection.distance)) continue;
      const owner = this.owner(intersection.object);
      if (!owner) continue;
      out.localPoint.copy(intersection.pointOnFace);
      owner.root.worldToLocal(out.localPoint);
      if (!Number.isFinite(out.localPoint.x + out.localPoint.y + out.localPoint.z)) continue;
      out.owner = owner;
      out.target = intersection.object;
      out.kind = kind;
      out.distance = intersection.distance;
    }
  }

  /** Squeeze explicitly routes the SDK's ray handle (not a new raycaster).
   * Use that same SDK ray candidate when arming a native distance grab. */
  gripOwner(pointer: MultiPointer | undefined): PanelOwner | null {
    return this.owner(pointer?.getPointer('ray').getIntersection()?.object);
  }
}

export const panelPointers = new PanelPointerState();
