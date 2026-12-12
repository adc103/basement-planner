import type { UIKit } from '@iwsdk/core';
import { feedback } from '../input/feedback.js';

/** A key is committed once at primary pointer-down, independent of where
 * the trigger is released. Squeeze (button 2) remains a panel-grab gesture. */
export function bindTypingKey(element: UIKit.Component<any> | null | undefined, enabled: () => boolean, action: () => void): () => void {
  if(!element)return ()=>{};
  const down=(event:{button?:number})=>{
    if((event.button!==undefined&&event.button!==0)||!enabled())return;
    feedback.unlock();feedback.emit('tap');action();
  };
  element.addEventListener('pointerdown',down);
  return ()=>element.removeEventListener('pointerdown',down);
}
