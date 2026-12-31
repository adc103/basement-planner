import './replay.css';
import { difference, unproject } from './depth-inspection.js';
import { Replay, lengthOf, unpack, type Snapshot } from './replay.js';
import type { LockedLine, P2 } from './line-room.js';
import { WallCloud } from './plane-survey.js';

const inches = (m: number) => (m / .0254).toFixed(1) + '″';
const seconds = (ms: number) => (ms / 1000).toFixed(2) + ' s';
export function openReplay(initialFile?: File): void {
  const panel = document.querySelector<HTMLDialogElement>('#viewer')!;
  panel.innerHTML = `
    <header><div><small>WALL LAB &nbsp; / &nbsp; REPLAY</small><h2>Corner inspection</h2></div>
      <button id="closeLab">Close</button></header>
    <label id="drop">Open a wall-test ZIP <input id="archive" type="file" accept=".zip"></label>
    <p role="status" id="message">Processed on this device. Drop a recording here or choose a file.</p>
    <section id="inspect" hidden>
      <div class="workbench"><div>
        <canvas width="1200" height="940" aria-label="Top view of measured surfaces, walls and headset"></canvas>
        <div class="legend"><label><input type="checkbox" id="points" checked> Depth</label>
          <label><input type="checkbox" id="actual" checked> Recorded</label>
          <label><input type="checkbox" id="newFit" checked> Planes</label>
          <label><input type="checkbox" id="final"> Final room</label></div>
        <p><button id="freeze">Freeze slice</button> <label><input type="checkbox" id="slice"> Raw slice at 1.60 m</label></p>
        <p id="compareKey"></p>
      </div><aside>
        <small id="clock"></small><h2 id="phase"></h2>
        <div id="ends"></div>
        <small>UNJOINED LENGTHS</small>
        <div id="lengths"></div>
        <label>Tape length (inches) <input type="number" min="0" step="any" id="tape"></label>
        <p id="errors"></p>
        <small>JUMP TO</small>
        <div id="jumps"></div>
        <p>Dashed lines show neighboring surfaces. Spread measures agreement between observations. The final room is an estimate.</p>
      </aside></div>
      <div class="transport"><button id="back" aria-label="Previous frame">Prev</button><button id="play">Play</button>
        <button id="forward" aria-label="Next frame">Next</button><input id="time" aria-label="Frame" type="range" min="0" value="0"></div>
      <p id="hint"></p>
      <details open><summary>Placement comparison</summary>
        <p>Each row compares the original lock with the plane preview from the last frame at or before it. A preview can still be waiting for confirmation. Select a row to inspect the next second.</p>
        <div class="scroll"><table><thead><tr><th>Wall</th><th>Recorded</th><th>Preview</th><th>+1 second</th><th>Auto lock</th></tr></thead><tbody id="results"></tbody></table></div>
      </details>
    </section>`;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>('#'+id)!;
  const input = (id: string) => get<HTMLInputElement>(id);
  const canvas = panel.querySelector('canvas')!, ctx = canvas.getContext('2d')!;
  const time = input('time'), message = get('message'), play = get('play');
  let animation = 0, generation = 0;
  const pause = () => { cancelAnimationFrame(animation); animation = 0; play.textContent = 'Play'; };
  get('closeLab').onclick = () => panel.close();
  panel.onclose = () => { generation++; pause(); panel.ondrop = null; panel.innerHTML = ''; };
  panel.showModal();

  async function load(file: File) {
    pause();
    const id = ++generation;
    get('inspect').hidden = true;
    panel.scrollTop = 0;
    message.textContent = 'Reading depth frames…';
    try {
      if (file.size > 110 * 1024 * 1024) throw Error('File is too large');
      const buffer = await file.arrayBuffer();
      if (id !== generation) return;
      const { meta, data } = unpack(new Uint8Array(buffer));
      const replay = new Replay(meta,data), frames: Snapshot[] = [];
      const cloud = new WallCloud(), count = meta.pictures.length;
      let radius = 2.5, start = performance.now();
      for (let i = 0; i < count; i++) {
        const f = replay.step(i);
        frames.push(f);
        for (const w of [...f.candidate, ...f.recorded]) radius = Math.max(radius,Math.abs(w.a[0]),Math.abs(w.b[0]),Math.abs(w.a[1]),Math.abs(w.b[1]));
        if (performance.now() - start > 24) {
          message.textContent = 'Reconstructing frame '+(i+1)+' of '+count;
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (id !== generation) return;
          start = performance.now();
        }
      }
      const tape = new Map<number,string>();
      input('tape').oninput = () => {
        tape.set(frames[+time.value].attempt,input('tape').value);
        compare(frames[+time.value]);
      };
      function compare(f: Snapshot) {
        const truth = Number(tape.get(f.attempt)) * .0254;
        const error = (l?: LockedLine) => l ? inches(Math.abs(lengthOf(l)-truth)) : '—';
        get('errors').textContent = truth>0 ? 'Absolute error · planes '+error(f.trial)+' / recorded '+error(f.original) : '';
      }
      const scale = 420 / radius;
      const x = (v: number) => 600 + v*scale, z = (v: number) => 470 + v*scale;
      const path = (a: P2,b: P2,color: string,width: number,dash = false) => {
        ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash ? [10,9] : []);
        ctx.beginPath(); ctx.moveTo(x(a[0]),z(a[1])); ctx.lineTo(x(b[0]),z(b[1])); ctx.stroke();
      };
      const mint = '#61f5c5', gold = '#ffc17b';
      const xyz = new Float32Array(320*320*3);
      let frozen = -1;
      function drawSlice(i: number) {
        const ref = frozen >= 0 ? replay.view(frozen) : null;
        const paint = (index: number, saved: boolean) => {
          const end = unproject(replay.view(index),xyz)*3;
          for (let j=0; j<end; j+=3) {
            if (Math.abs(xyz[j+1]-1.6) > .05) continue;
            const gap = ref && !saved ? difference(ref,xyz[j],xyz[j+1],xyz[j+2]) : NaN;
            ctx.fillStyle = saved ? '#facc15' : gap <= .02 ? mint : gap <= .05 ? '#ff994e' : gap > .05 ? '#ef4444' : '#87ccff';
            ctx.fillRect(x(xyz[j]),z(xyz[j+2]),saved ? 6 : 3,saved ? 6 : 3);
          }
        };
        if (ref) paint(frozen,true);
        paint(i,false);
      }
      function draw(index: number) {
        const i = Math.min(count-1,Math.max(0,index)), f = frames[i];
        time.value = String(i);
        ctx.fillStyle = '#0c2027'; ctx.fillRect(0,0,1200,940);
        for (let j = -Math.min(80,Math.ceil(600/scale)); j <= Math.min(80,600/scale); j+=.5) {
          path([j,-radius*2],[j,radius*2],'#20373e',1);
          path([-radius*2,j],[radius*2,j],'#20373e',1);
        }
        get('freeze').textContent = frozen < 0 ? 'Freeze slice' : 'Clear reference';
        get('compareKey').textContent = frozen < 0 ? '' : 'Yellow reference at '+seconds(frames[frozen].at)+' · green within 2 cm · orange within 5 cm · red over 5 cm · blue outside overlap';
        if (input('slice').checked && input('points').checked) drawSlice(i);
        else if (input('points').checked) {
          for (let b = Math.max(0,i-12); b <= i; b++) {
            const roof = meta.ceiling ?? 2.4;
            cloud.fill(replay.view(b),Math.min(1.45,roof-.85),roof-.13);
            ctx.fillStyle = b === i ? '#b6dfff9c' : '#8dbec423';
            for (let k=0;k<cloud.size;k+=3) ctx.fillRect(x(cloud.xyz[k]),z(cloud.xyz[k+2]),3,3);
          }
        }
        const lines = (walls: LockedLine[], color: string, width: number) => walls.forEach((w,j) => {
          path(w.a,w.b,color,width);
          [w.a,w.b].forEach((p,k) => {
            const far = w.next?.[k];
            if (far) path(p,far,color,3,true);
            ctx.fillStyle = color;
            ctx.beginPath(); ctx.arc(x(p[0]),z(p[1]),width,0,Math.PI*2); ctx.fill();
            if (color===mint && j===walls.length-1) {
              ctx.font = 'bold 25px system-ui'; ctx.fillText(k?'B':'A',x(p[0])+10,z(p[1])-13);
            }
          });
        });
        if (input('final').checked) lines(meta.walls,'#97a6bb',12);
        if (input('actual').checked) lines(f.recorded,gold,8);
        if (input('newFit').checked) lines(f.candidate,mint,5);
        const h = f.head;
        ctx.save(); ctx.translate(x(h[12]),z(h[14])); ctx.rotate(Math.atan2(-h[8],h[10]));
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(0,-23); ctx.lineTo(15,13); ctx.lineTo(0,7); ctx.lineTo(-15,13); ctx.fill(); ctx.restore();
        path([-550/scale,420/scale],[-550/scale+.5,420/scale],'#fff',4);
        ctx.font = '21px system-ui'; ctx.fillText('50 cm',50,875);
        get('clock').textContent = seconds(f.at)+'   /   '+(i+1)+' of '+count;
        get('phase').textContent = f.stage;
        get('ends').replaceChildren();
        f.evidence?.forEach((e,k) => {
          const box = document.createElement('div');
          box.className = e.ready ? 'ready' : 'pending';
          box.textContent = (k?'B':'A')+' · '+e.reason+'\n'+e.views+' views · '+inches(e.spread)+' spread';
          get('ends').append(box);
        });
        const l = f.trial, recorded = f.original;
        input('tape').value = tape.get(f.attempt) ?? '';
        input('tape').disabled = !l && !recorded;
        compare(f);
        get('lengths').textContent = 'Planes   '+(l?inches(lengthOf(l)):'—')+'\nRecorded   '+(recorded?inches(lengthOf(recorded)):'—');
        get('hint').textContent = f.lockAt ? 'Plane lock at '+seconds(f.lockAt) :
          f.held ? 'Look completed   A '+Math.round(f.held[0]*100)+'%   B '+Math.round(f.held[1]*100)+'%' : 'Use the arrow buttons to step one frame.';
      }
      get('jumps').replaceChildren();
      let initial = 0, number = 0;
      for (const e of meta.events) {
        if (e.mode === 'frozen' && e.frameAt !== undefined) {
          const saved = frames.findIndex(f => f.at === e.frameAt);
          if (saved >= 0) {
            const mark = document.createElement('button');
            mark.textContent = 'Freeze '+seconds(e.frameAt);
            mark.onclick = () => { pause(); frozen=saved; input('slice').checked=input('points').checked=true; draw(saved); };
            get('jumps').append(mark);
          }
        }
        if (!e.start && !e.lock && !e.undo && !e.reset) continue;
        const i = frames.findIndex(f => f.at >= e.at);
        if (i<0) continue;
        const button = document.createElement('button');
        button.textContent = e.start ? 'Start '+(++number) : e.lock ? 'Lock '+number : e.undo ? 'Undo' : 'Reset';
        if (e.lock && !initial) initial = i;
        button.onclick = () => { pause(); draw(i); };
        get('jumps').append(button);
      }
      const results = get('results');
      results.replaceChildren();
      let wall = 0;
      for (const e of meta.events) {
        if (!e.lock) continue;
        let before = frames.length-1;
        while (before >= 0 && frames[before].at > e.at) before--;
        if (before < 0) continue;
        const f = frames[before];
        let later = before;
        while (later+1 < count && frames[later+1].at <= e.at+1000 && frames[later+1].attempt === f.attempt) later++;
        const after = later > before && frames[later].at >= e.at+650 ? frames[later].trial : undefined;
        const locked = frames.find(g => g.attempt === f.attempt && g.lockAt !== undefined);
        const row = document.createElement('tr');
        const jump = document.createElement('button');
        jump.textContent = 'Wall '+(++wall);
        jump.onclick = () => { pause(); draw(after ? later : before); };
        row.insertCell().append(jump);
        for (const line of [e.lock,f.trial,after]) row.insertCell().textContent = line ? inches(lengthOf(line)) : '—';
        row.insertCell().textContent = locked ? seconds(locked.lockAt!) : 'Held';
        results.append(row);
      }
      input('slice').checked = meta.report.display === 'raw';
      input('points').checked = true;
      input('slice').onchange = () => {
        if (!input('slice').checked) frozen=-1;
        else input('points').checked=true;
        draw(+time.value);
      };
      get('freeze').onclick = () => {
        pause();
        frozen = frozen < 0 ? +time.value : -1;
        input('points').checked = input('slice').checked = true;
        draw(+time.value);
      };
      time.max = String(count-1);
      time.oninput = () => { pause(); draw(+time.value); };
      for (const key of ['points','actual','newFit','final']) input(key).onchange = () => draw(+time.value);
      get('back').onclick = () => { pause(); draw(+time.value-1); };
      get('forward').onclick = () => { pause(); draw(+time.value+1); };
      play.onclick = () => {
        if (animation) return pause();
        if (+time.value===count-1) draw(0);
        const base = performance.now()-frames[+time.value].at;
        play.textContent = 'Pause';
        const tick = (now: number) => {
          let i = +time.value;
          while (i+1<count && frames[i+1].at<=now-base) i++;
          if (i!==+time.value) draw(i);
          if (i===count-1) pause(); else animation=requestAnimationFrame(tick);
        };
        animation=requestAnimationFrame(tick);
      };
      get('inspect').hidden = false;
      message.textContent = file.name+' · '+count+' frames · '+meta.pictures[0].width+' px'+(meta.report.truncated?' · truncated':'');
      draw(initial);
    } catch {
      if (id === generation) message.textContent = 'Could not read this recording. Choose an original wall-test ZIP.';
    }
  }
  input('archive').onchange = () => { const file = input('archive').files?.[0]; if (file) void load(file); };
  if (initialFile) void load(initialFile);
  panel.ondragover = e => e.preventDefault();
  panel.ondrop = e => { e.preventDefault(); const file = e.dataTransfer?.files[0]; if (file) void load(file); };
}
