import { MeshModel, type MeshRequest } from './mesh-model.js';
const model=new MeshModel();
self.onmessage=(event:MessageEvent<MeshRequest>)=>self.postMessage(model.run(event.data));
