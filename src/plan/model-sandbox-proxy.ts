// This source runs only in a dedicated worker owned by an opaque-origin iframe.
// No Three.js bundle, browser credentials or network capabilities are passed in.
export const PROXY_SOURCE = String.raw`
const commands = [];
const cap = (n, max, what) => { if(n > max) throw Error(what + " exceeds budget"); };
const finite = n => { if(typeof n !== "number" || !Number.isFinite(n) || Math.abs(n)>1000000) throw Error("Invalid numeric geometry argument"); return n; };
class Vector2 {
  constructor(x=0,y=0){this.set(x,y)} set(x,y){this.x=x;this.y=y;return this}
  clone(){return new Vector2(this.x,this.y)} toArray(){return [this.x,this.y]}
}
class Vector3 extends Vector2 {
  constructor(x=0,y=0,z=0){super(x,y);this.z=z}
  set(x,y,z=0){super.set(x,y);this.z=z;return this} clone(){return new Vector3(this.x,this.y,this.z)}
  setScalar(s){return this.set(s,s,s)}
  toArray(){return [this.x,this.y,this.z]} copy(v){return this.set(v.x,v.y,v.z)}
  add(v){return this.set(this.x+v.x,this.y+v.y,this.z+v.z)}
  sub(v){return this.set(this.x-v.x,this.y-v.y,this.z-v.z)}
  multiplyScalar(s){return this.set(this.x*s,this.y*s,this.z*s)}
  normalize(){return this.multiplyScalar(1/(Math.hypot(this.x,this.y,this.z)||1))}
}
class Euler extends Vector3 { constructor(x=0,y=0,z=0,order='XYZ'){super(x,y,z);this.order=order} }
class Quaternion {
  constructor(x=0,y=0,z=0,w=1){this.set(x,y,z,w)}
  set(x,y,z,w){Object.assign(this,{x,y,z,w});return this}
  copy(q){return this.set(q.x,q.y,q.z,q.w)}
  setFromAxisAngle(a,t){const s=Math.sin(t/2);return this.set(a.x*s,a.y*s,a.z*s,Math.cos(t/2))}
  multiply(q){const {x,y,z,w}=this;return this.set(w*q.x+x*q.w+y*q.z-z*q.y,w*q.y-x*q.z+y*q.w+z*q.x,w*q.z+x*q.y-y*q.x+z*q.w,w*q.w-x*q.x-y*q.y-z*q.z)}
  setFromEuler(e){this.set(0,0,0,1);for(const axis of e.order){const v=new Vector3(axis==='X'?1:0,axis==='Y'?1:0,axis==='Z'?1:0);this.multiply(new Quaternion().setFromAxisAngle(v,e[axis.toLowerCase()]))}return this}
}
class Matrix4 {
  constructor(){this.identity()} identity(){this.elements=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];return this}
  clone(){return new Matrix4().fromArray(this.elements)} fromArray(e){this.elements=Array.from(e);return this}
  set(...e){return this.fromArray([e[0],e[4],e[8],e[12],e[1],e[5],e[9],e[13],e[2],e[6],e[10],e[14],e[3],e[7],e[11],e[15]])}
  multiply(m){const a=this.elements,b=m.elements,r=[];for(let c=0;c<4;c++)for(let row=0;row<4;row++)r.push(a[row]*b[c*4]+a[4+row]*b[c*4+1]+a[8+row]*b[c*4+2]+a[12+row]*b[c*4+3]);return this.fromArray(r)}
  premultiply(m){return this.fromArray(m.clone().multiply(this).elements)}
  makeTranslation(x,y,z){return this.identity().setPosition(x,y,z)}
  setPosition(x,y,z){if(typeof x==='object')({x,y,z}=x);this.elements[12]=x;this.elements[13]=y;this.elements[14]=z;return this}
  makeScale(x,y,z){this.identity();this.elements[0]=x;this.elements[5]=y;this.elements[10]=z;return this}
  makeRotationX(a){return this.compose(new Vector3(),new Quaternion().setFromAxisAngle(new Vector3(1,0,0),a),new Vector3(1,1,1))}
  makeRotationY(a){return this.compose(new Vector3(),new Quaternion().setFromAxisAngle(new Vector3(0,1,0),a),new Vector3(1,1,1))}
  makeRotationZ(a){return this.compose(new Vector3(),new Quaternion().setFromAxisAngle(new Vector3(0,0,1),a),new Vector3(1,1,1))}
  compose(p,q,s){const {x,y,z,w}=q;return this.fromArray([(1-2*y*y-2*z*z)*s.x,2*(x*y+z*w)*s.x,2*(x*z-y*w)*s.x,0,2*(x*y-z*w)*s.y,(1-2*x*x-2*z*z)*s.y,2*(y*z+x*w)*s.y,0,2*(x*z+y*w)*s.z,2*(y*z-x*w)*s.z,(1-2*x*x-2*y*y)*s.z,0,p.x,p.y,p.z,1])}
}
class Path {
  constructor(points=[]){this.ops=[];if(points.length){this.moveTo(points[0].x,points[0].y);for(const p of points.slice(1))this.lineTo(p.x,p.y)}}
  op(name,args){cap(this.ops.length+1,128,'Path');this.ops.push([name,...args]);return this}
  moveTo(...a){return this.op('moveTo',a)} lineTo(...a){return this.op('lineTo',a)}
  quadraticCurveTo(...a){return this.op('quadraticCurveTo',a)} bezierCurveTo(...a){return this.op('bezierCurveTo',a)}
  absarc(...a){return this.op('absarc',a)} closePath(){return this.op('closePath',[])}
}
class Shape extends Path {constructor(points){super(points);this.holes=[]}}
class CatmullRomCurve3 {constructor(points,closed=false,curveType='centripetal',tension=.5){this.points=points.map(p=>p.toArray());this.closed=closed;this.curveType=curveType;this.tension=tension}}
class Geometry {
  constructor(type,args){this.type=type;this.args=args;this.matrix=new Matrix4()}
  clone(){const g=new Geometry(this.type,this.args);g.matrix=this.matrix.clone();return g}
  applyMatrix4(m){this.matrix.premultiply(m);return this}
  translate(x,y,z){return this.applyMatrix4(new Matrix4().makeTranslation(x,y,z))}
  rotateX(a){return this.applyMatrix4(new Matrix4().makeRotationX(a))} rotateY(a){return this.applyMatrix4(new Matrix4().makeRotationY(a))} rotateZ(a){return this.applyMatrix4(new Matrix4().makeRotationZ(a))}
  scale(x,y,z){return this.applyMatrix4(new Matrix4().makeScale(x,y,z))}
}
const primitive = type => class extends Geometry {constructor(...args){super(type,args)}};
class LatheGeometry extends Geometry {constructor(points,...args){super('lathe',[points.map(p=>p.toArray()),...args])}}
class ExtrudeGeometry extends Geometry {constructor(shape,options={}){super('extrude',[shape,options])}}
class TubeGeometry extends Geometry {constructor(curve,...args){super('tube',[curve,...args])}}
class Color {
  constructor(value=0xffffff){
    if(value instanceof Color)value=value.getHex();
    if(typeof value==='string' && /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(value)){
      const hex=value.slice(1);value=parseInt(hex.length===3?[...hex].map(c=>c+c).join(''):hex,16);
    }
    if(!Number.isInteger(value)||value<0||value>0xffffff)throw Error('Use a valid hex color');
    this.hex=value;
  }
  getHex(){return this.hex}
  getStyle(){return '#'+this.hex.toString(16).padStart(6,'0')}
}
const normalizeColor=color=>color instanceof Color?color.getHex():color;
class MeshStandardMaterial {constructor(options={}){Object.assign(this,options);this.color=new Color(options.color??'#aaaaaa')}}
class Group {
  constructor(){this.children=[];this.position=new Vector3();this.rotation=new Euler();this.quaternion=new Quaternion();this.scale=new Vector3(1,1,1)}
  add(...objects){cap(this.children.length+objects.length,120,'Group');this.children.push(...objects);return this}
  rotateX(a){this.rotation.x+=a;return this} rotateY(a){this.rotation.y+=a;return this} rotateZ(a){this.rotation.z+=a;return this}
}
class Mesh extends Group {constructor(geometry,material){super();this.geometry=geometry;this.material=material}}
const THREE=Object.freeze({Vector2,Vector3,Color,Euler,Quaternion,Matrix4,Shape,Path,CatmullRomCurve3,Group,Mesh,MeshStandardMaterial,BoxGeometry:primitive('box'),CylinderGeometry:primitive('cylinder'),ConeGeometry:primitive('cone'),SphereGeometry:primitive('sphere'),TorusGeometry:primitive('torus'),LatheGeometry,ExtrudeGeometry,TubeGeometry,MathUtils:{degToRad:a=>a*Math.PI/180}});
const scene=new Group();
const roundedBox=(w,d,h,r)=>new Geometry('roundedBox',[w,d,h,r]);
const add=(g,o={})=>{
  if(!(g instanceof Geometry))throw Error('add requires a supported geometry');
  cap(commands.length+1,120,'Model command count');
  const {color='#aaaaaa',finish='matte',roughness,metalness,opacity,part,pos=[0,0,0],rot=[0,0,0],scale=[1,1,1],mirrorX=false}=o;
  const matrix=new Matrix4().compose(new Vector3(...pos),new Quaternion().setFromEuler(new Euler(...rot)),new Vector3(...scale)).multiply(g.matrix);
  commands.push({type:g.type,args:g.args,matrix:matrix.elements,style:{color:normalizeColor(color),finish,roughness,metalness,opacity,part},mirrorX});
};
const walk=(obj,parent,depth=0)=>{
  cap(depth,12,'Group depth');const q=obj.quaternion;
  const m=parent.clone().multiply(new Matrix4().compose(obj.position,q.x||q.y||q.z||q.w!==1?q:new Quaternion().setFromEuler(obj.rotation),obj.scale));
  if(obj.geometry){cap(commands.length+1,120,'Model command count');const {color='#aaaaaa',finish='matte',roughness,metalness,opacity,part}=obj.material||{};commands.push({type:obj.geometry.type,args:obj.geometry.args,matrix:m.clone().multiply(obj.geometry.matrix).elements,style:{color:normalizeColor(color),finish,roughness,metalness,opacity,part},mirrorX:false})}
  for(const child of obj.children)walk(child,m,depth+1)
};
`;

export function sandboxProgram(code: string): string {
  return (
    PROXY_SOURCE +
    '\nfunction build(){\n' +
    code +
    '\n}\ntry { build(); walk(scene,new Matrix4()); self.postMessage({commands}); } catch(e){ self.postMessage({error:String(e?.message??e).slice(0,400)}); }'
  );
}
