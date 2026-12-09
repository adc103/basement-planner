import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { sandboxProgram } from '../src/plan/model-sandbox-proxy';
import { validateCommands, validateGeometryBudget } from '../src/plan/model-sandbox';
import { compileFixtureModel, disposeFixtureModel } from '../src/plan/fixture-models';
import type { ScriptModel } from '../src/core/proceduralModel';

function run(code:string, timeout=1500):Promise<unknown>{
  return new Promise((resolve,reject)=>{
    const worker=new Worker('const {parentPort}=require("node:worker_threads"); globalThis.self={postMessage:m=>parentPort.postMessage(m)};\n'+sandboxProgram(code),{eval:true});
    const done=()=>{clearTimeout(timer);void worker.terminate();};
    const timer=setTimeout(()=>{done();reject(new Error('timeout'));},timeout);
    worker.once('error',e=>{done();reject(e);});
    worker.once('message',m=>{done();if(m.error)reject(new Error(m.error));else resolve(m.commands);});
  });
}
const chair=`
add(roundedBox(20,20,3,1),{color:'#abc',finish:'wood',pos:[0,0,18]});
for(const x of [-8,8]) for(const y of [-8,8]){
  const g=new THREE.LatheGeometry([new THREE.Vector2(1,0),new THREE.Vector2(.8,8),new THREE.Vector2(1.25,16)],12).rotateX(Math.PI/2);
  add(g,{color:'#996644',finish:'wood',pos:[x,y,0]});
}
const s=new THREE.Shape();s.moveTo(-9,0);s.lineTo(9,0);s.lineTo(9,13);s.quadraticCurveTo(0,17,-9,13);s.closePath();
const h=new THREE.Path();h.moveTo(-3,4);h.lineTo(-3,9);h.lineTo(3,9);h.lineTo(3,4);h.closePath();s.holes.push(h);
add(new THREE.ExtrudeGeometry(s,{depth:1,bevelEnabled:false}).rotateX(Math.PI/2),{color:'#ab9',finish:'wood',pos:[0,9,19]});
const curve=new THREE.CatmullRomCurve3([new THREE.Vector3(-8,0,20),new THREE.Vector3(0,0,22),new THREE.Vector3(8,0,20)]);
add(new THREE.TubeGeometry(curve,12,.5,8,false),{color:'#333',finish:'metal'});
`;
describe('isolated geometry proxy',()=>{
  it('records loops, lathe, curved extrusion with holes, tube and rounded box, then merges finite buffers',async()=>{
    const cmds=validateCommands(await run(chair));expect(cmds).toHaveLength(7);
    const model:ScriptModel={kind:'script',bounds:[20,20,34],code:chair};
    const compiled=compileFixtureModel(model,cmds);
    expect(compiled.size).toBe(2);
    for(const {geometry,translucent} of compiled.values()){
      expect(translucent).toBe(false);expect(geometry.getAttribute('position').count).toBeGreaterThan(0);
      expect(geometry.getAttribute('position').array.every(Number.isFinite)).toBe(true);
    }
    disposeFixtureModel(compiled);
  });
  it('flattens nested meshes with position, rotation, quaternion and geometry transforms', async()=>{
    const commands=validateCommands(await run(`const g=new THREE.Group();g.position.set(1,2,3);g.rotation.z=Math.PI/2;
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(2,3,4).translate(0,0,2),new THREE.MeshStandardMaterial({color:0xaabbcc,finish:'metal'}));
    mesh.position.set(2,0,0);mesh.quaternion.setFromAxisAngle(new THREE.Vector3(0,0,1),Math.PI/2);g.add(mesh);scene.add(g);`));
    expect(commands).toHaveLength(1);
    expect(commands[0].matrix.slice(12,15)).toEqual([expect.closeTo(1),expect.closeTo(4),expect.closeTo(5)]);
    expect(commands[0].style).toMatchObject({finish:'metal',color:0xaabbcc});
    expect(()=>validateGeometryBudget(commands)).not.toThrow();
  });
  it('normalizes Color objects, short and full hex colors, and scalar group transforms',async()=>{
    const commands=validateCommands(await run(`const c=new THREE.Color('#aB3');
      if(c.getHex()!==0xaabb33||c.getStyle()!=='#aabb33')throw Error('Color methods');
      const group=new THREE.Group();group.scale.setScalar(2);
      const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial({color:new THREE.Color(0x123456)}));
      mesh.position.setScalar(3);group.add(mesh);scene.add(group);
      add(new THREE.BoxGeometry(1,1,1),{color:c});
      add(new THREE.BoxGeometry(1,1,1),{color:new THREE.Color('#112233').getStyle()});`));
    expect(commands.map(c=>c.style.color)).toEqual([0xaabb33,'#112233',0x123456]);
    expect(commands[2].matrix.slice(12,15)).toEqual([6,6,6]);
    expect(commands[2].matrix[0]).toBe(2);
    expect(()=>validateGeometryBudget(commands)).not.toThrow();
    await expect(run('new THREE.Color("not a color")')).rejects.toThrow(/valid hex color/);
  });
  it('rejects syntax failures, runtime errors and infinite loops in a killable worker',async()=>{
    await expect(run('const x = ;')).rejects.toThrow();
    await expect(run('throw Error("broken")')).rejects.toThrow('broken');
    await expect(run('while(true){}',150)).rejects.toThrow('timeout');
  });
  it('rejects excessive commands and geometry budgets',async()=>{
    await expect(run('for(let i=0;i<121;i++) add(new THREE.BoxGeometry(1,1,1))')).rejects.toThrow(/budget/);
    const cmds=validateCommands(await run('for(let i=0;i<20;i++) add(new THREE.SphereGeometry(10,48,32))'));
    expect(()=>validateGeometryBudget(cmds)).toThrow(/25,000 triangles/);
  });
  it('does not expose browser localStorage to the script',async()=>{
    await expect(run('if(typeof localStorage!=="undefined" || typeof parent!=="undefined") throw Error("storage exposed"); add(new THREE.BoxGeometry(1,1,1))')).resolves.toHaveLength(1);
  });
});
