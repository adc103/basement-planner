import type {Landmarks} from './landmark-fit.js';

// Normalized photo coordinates. A point at the image limit is a framing
// warning, never evidence that the real edge is at exactly that pixel.
export function framingHint({points}:Landmarks){
  const sides=['left','right','top','bottom'];
  const counts=sides.map((_,i)=>points.filter(([x,y])=>[x,1-x,y,1-y][i]<=.015).length);
  const most=Math.max(...counts);
  if(!most)return;
  const edge=sides[counts.indexOf(most)];
  return 'Step back and leave space around the '+edge+' edge.';
}

export function geometryHint(flags:string[],absolute:number){
  if(flags.includes('unconfirmed depth'))return 'Hold still and take another photo to confirm depth.';
  // A tabletop silhouette often includes background. Require separate
  // evidence of a poor surface fit before rejecting an otherwise usable shot.
  const unstable=flags.includes('rim inconsistent')||flags.includes('interior disagreement');
  if(unstable&&flags.includes('opposite edges disagree')&&absolute>2)
    return 'The edges disagree. Take a straighter photo with all corners visible.';
  if(flags.includes('sparse support')&&flags.includes('interior disagreement'))
    return 'Too few reliable depth readings. Move closer and hold still.';
}

export function measurementNote(flags:string[]){
  if(flags.some(f=>f.startsWith('shelf front')))return 'Shelf front inferred from the wall and back edges.';
  if(flags.includes('thin rail'))return 'Check the tube diameter.';
  if(flags.includes('corner inferred'))return 'One corner was inferred. Check the outline.';
  if(flags.includes('opposite edges disagree'))return 'Opposite edges differ. Check the corners.';
  return flags.length?'Depth varies near the edges. Check the outline.':'';
}
