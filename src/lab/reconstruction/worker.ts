import { WallModel, type FrameMessage, type QueryMessage, type ResetMessage } from './model.js';
export type { FrameMessage, QueryMessage, ResetMessage, ModelResponse } from './model.js';
const model=new WallModel();
self.onmessage=(event:MessageEvent<FrameMessage|QueryMessage|ResetMessage>)=>{
  const result=model.run(event.data);
  if(result)self.postMessage(result);
};
