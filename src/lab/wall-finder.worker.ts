import { decode, floorFit, type RawDepth } from './depth-decode.js';
import { WallFinder } from './wall-finder.js';

const finder = new WallFinder();
let waiting: RawDepth[] = [];
/** Which way up the headset sends its pictures: settled by the first few, by which way puts the floor underfoot. */
let flip: boolean | null = null;
let up = 0, down = 0;

self.onmessage = (e: MessageEvent<RawDepth>) => {
  const f = e.data;
  if (flip === null) {
    waiting.push(f);
    up += floorFit(decode(f, false));
    down += floorFit(decode(f, true));
    if (waiting.length < 4 || (Math.abs(up - down) < 0.4 && waiting.length < 20)) return self.postMessage({ waiting: true });
    flip = down > up;
    for (const w of waiting) finder.add(decode(w, flip));
    waiting = [];
  } else finder.add(decode(f, flip));
  const t = performance.now();
  const found = finder.find();
  self.postMessage({ found, ms: performance.now() - t, flip, up, down });
};
