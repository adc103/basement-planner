import type { Entity } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { say } from '../app/say.js';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { faceAt, findRoomFaces } from '../core/rooms.js';

/** The last room the walls being added closed off, planned or real: Done opens it. */
let closed = '';

/** Note the rooms a wall just closed, and say so: "Room 1 closed: 61 sq ft." Empty when it closed none. */
export function noteClosedRooms(ids: readonly string[]): string {
  const { plan } = appContext().session.store;
  const room = plan.rooms.find((r) => r.id === ids.at(-1));
  if (!room) return '';
  closed = room.id;
  return `${room.name} closed: ${(faceAt(findRoomFaces(plan), room.seed)?.areaSqFt ?? 0).toFixed(0)} sq ft.`;
}

/** Done after closing a room opens it, so its name, floor and ceiling are the next thing you see. */
export function openClosedRoom(app: Entity): void {
  // From one wall tool to the other: still building.
  const tool = app.getValue(AppState, 'tool');
  if (tool === Tool.Walls || tool === Tool.RealWall || tool === Tool.RealDoor) return;
  const room = appContext().session.store.plan.rooms.find((r) => r.id === closed);
  closed = '';
  if (!room || tool !== Tool.Select || app.getValue(AppState, 'selectedId')) return;
  app.setValue(AppState, 'selectedKind', Selection.Room);
  app.setValue(AppState, 'selectedId', room.id);
  say(app, `${room.name}: name it, then pick its floor and ceiling.`);
}
