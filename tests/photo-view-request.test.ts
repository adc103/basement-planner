import {expect,it,vi} from 'vitest';
import {aiService} from '../src/ai/service';
import {PlannerTurn} from '../src/ai/planner-tools';
import {defaultAIConfig} from '../src/ai/config';
import {createPlanSession} from '../src/app/planSession';

// Drawing needs a browser canvas; this checks the request around it.
vi.mock('../src/capture/photo-view',async load=>({...await load<object>(),
  renderPhotoView:async()=>new Blob(['zoomed'],{type:'image/jpeg'})}));

it('sends the requested image to the model after the tool result',async()=>{
  const {store,review}=createPlanSession({storage:null});
  const blob=new Blob(['photo'],{type:'image/jpeg'});
  const tools=new PlannerTurn({plan:store.plan,marks:[],photos:[{blob}],epoch:1},review,[]);
  const reply=(content:string|null,tool_calls?:unknown[])=>Response.json({choices:[{message:{content,tool_calls}}]});
  let round=0;
  await aiService.ask({tools,plan:store.plan,marks:[],selection:null,prompt:'How big is this?',photos:[{blob}],
    config:{...defaultAIConfig('openrouter'),apiKey:'test-only-key'}},{
    fetch:async(_url,init)=>{
      const {messages}=JSON.parse(String(init?.body));
      if(++round===1)return reply(null,[{id:'a',type:'function',function:{name:'viewPhoto',arguments:'{"photoIndex":0,"box":[0,0,0.5,0.5]}'}}]);
      expect(messages.at(-2)).toMatchObject({role:'tool',tool_call_id:'a'});
      const last=messages.at(-1);
      expect(last.role).toBe('user');
      expect(last.content[0].text).toContain('[0,0,0.5,0.5]');
      expect(last.content[1].image_url.url).toBe('data:image/jpeg;base64,'+btoa('zoomed'));
      return reply('{"reply":"About 30 inches."}');
    }});
  expect(round).toBe(2);
});
