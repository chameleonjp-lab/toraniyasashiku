import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const src=html.slice(html.indexOf('const START_COUNT_SLUG = "torani_yasashiku";'),html.indexOf('return createToraStartHandoff(win);'));
const expose=vm.runInNewContext(src+'\ncreateToraStartHandoff');
const prefix='torani_yasashiku:play-start-handoff:v1:';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const at=Date.parse('2026-12-09T14:59:59Z');
const raw=i=>JSON.stringify({startedAt:at+i,legacyAttempted:false});
function fixture(write,arr=[[prefix+a,raw(0)],[prefix+b,raw(1)]],lockRequest){
 const rows=new Map(arr),events=[],timers=[];let clock=at,loads=0;
 const win={navigator:{onLine:true,locks:lockRequest?{request:lockRequest}:undefined},localStorage:{get length(){return rows.size;},key:i=>[...rows.keys()][i]??null,
  getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)},
  addEventListener(){},dispatchEvent:e=>events.push(e),setTimeout:(_f,d)=>{timers.push(d);return 1;},clearTimeout(){}};
 const handoff=expose(win,{enabled:true,now:()=>clock,load:async()=>{loads++;return {PLAY_START_DURABLE_HANDOFF:1,recordPlayStart:write};}});
 return {rows,handoff,timers,move:ms=>{clock=at+ms;},loads:()=>loads};
}
for(const throws of [false,true])test('a '+(throws?'throw':'negative receipt')+' cannot stop the following start',async()=>{
 const calls=[];
 const f=fixture(async (slug,p)=>{
   calls.push([slug,p.id,p.startedAt]);
   if(p.id===a){if(throws)throw Error('deferred');return false;}
   return true;
 });
 await f.handoff.flush();
 assert.deepEqual(calls,[['torani_yasashiku',a,at],['torani_yasashiku',b,at+1]]);
 assert.equal(f.rows.get(prefix+a),raw(0));
 assert.equal(f.rows.has(prefix+b),false);
});
test('a concurrent different value is not deleted after handing off the earlier receipt',async()=>{
 let release, entered;
 const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const f=fixture(async()=>{entered();await gate;return true;},[[prefix+a,raw(0)]]);
 await started;
 f.rows.set(prefix+a,raw(12));
 release();
 await f.handoff.flush();
 assert.equal(f.rows.get(prefix+a),raw(12));
});

test('a valid module is reused across retrying one deferred start',async()=>{
 let accepted=false;
 const f=fixture(async()=>accepted,[[prefix+a,raw(0)]]);
 await f.handoff.flush();
 assert.ok(f.rows.has(prefix+a));
 accepted=true;
 f.move(40000);
 await f.handoff.flush();
 assert.equal(f.rows.has(prefix+a),false);
 assert.equal(f.loads(),1);
});

test('a synchronous storage denial falls back to the durable receiver with the same ID and time',async()=>{
 const offered=[];
 const receiver=async()=>false;
 receiver.durable=async (slug,data)=>{offered.push([slug,data.id,data.startedAt]);return true;};
 const f=fixture(receiver,[[prefix+a,raw(0)]]);
 await f.handoff.flush();
 assert.deepEqual(offered,[['torani_yasashiku',a,at]]);
 assert.equal(f.rows.has(prefix+a),false);
});

test('reopening does not recreate a saved start transferred while a different tab held the lock',async()=>{
 let release, entered, sent=0;
 const ready=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
 const lock=async (_key,_opts,callback)=>{entered();await hold;return callback({});};
 const f=fixture(()=>{sent++;return true;},[[prefix+a,raw(0)]],lock);
 await ready;
 f.rows.delete(prefix+a);
 release();
 await f.handoff.flush();
 assert.equal(sent,0);
 assert.equal(f.rows.has(prefix+a),false);
});

for(const kind of ['timer','pagehide','indexeddb request in flight'])test('local save recovers while offline: '+kind,()=>{
 const rows=new Map(),callbacks=new Map(),listeners=new Map();let writable=false,k=0,loads=0,current=at+981;
 const win={navigator:{onLine:false},indexedDB:kind.startsWith('indexeddb')?{open:()=>({})}:undefined,
  get localStorage(){if(!writable)throw Error('temporarily unavailable');return {get length(){return rows.size},key:i=>[...rows.keys()][i],getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};},
  addEventListener:(event,fn)=>listeners.set(event,fn),dispatchEvent(){},
  setTimeout(fn){callbacks.set(++k,fn);return k;},clearTimeout:n=>callbacks.delete(n)};
 const queue=expose(win,{enabled:true,now:()=>current,load:async()=>{loads++;throw Error('offline');}});
 queue.record(a);assert.equal(rows.size,0);
 writable=true;current+=2000;
 if(kind==='pagehide')listeners.get('pagehide')();
 else for(const [n,fn] of [...callbacks]){callbacks.delete(n);fn();}
 assert.equal(rows.get(prefix+a),raw(981));assert.equal(callbacks.size,0);assert.equal(loads,0);
});


function board(c){
  const rect={left:0,top:0,right:390,bottom:844};
  Object.assign(c.window,{innerWidth:390,innerHeight:844});
  c.app.getBoundingClientRect=()=>rect;
  c.game={closest:()=>null,getBoundingClientRect:()=>rect,contains:node=>node===c.game};
  c.document.elementFromPoint=()=>c.game;
  c.getComputedStyle=()=>({visibility:'visible',opacity:'1'});
  c.requestAnimationFrame=()=>{};
  c.resize=()=>{};
  c.last=0;
  return rect;
}

for (const scenario of ['early','GO','pagehide-first','pageshow-only','pageshow-hidden']) test('wait for playable foreground: '+scenario,()=>{
  const hiddenAt=scenario==='early'?1:4;
  const navigation=scenario.startsWith('page');
  const page=new EventTarget();
  const queue=[], wake=new EventTarget(), seen=[];
  let now=100;
  const noop=()=>{},el={classList:{add:noop,remove:noop}};
  const c={home:el,nameScreen:el,result:el,pauseBox:el,count:el,playerEl:el,copyStatus:{},
    window:page,document:wake,mode:"home",objects:[],fx:{},app:{dataset:{}},W:390,H:844,
    clearToraResultFile:noop,playEffect:noop,lockResultActions:noop,hud:noop,
    performance:{now:()=>now},setTimeout:(fn,ms)=>queue.push([fn,ms]),
    playStartHandoff:{record:()=>seen.push(now)},say:noop,unlockSound:noop};
  const begin=html.indexOf('let playCountdownEpoch='),end=html.indexOf('function update(dt)',begin);
  assert.ok(begin>=0&&end>begin);
  board(c);
  c.update=noop;
  vm.runInNewContext(html.slice(begin,end)+html.slice(html.indexOf('function loop(t)'),html.indexOf('function pos(ev)')),c);
  const fire=()=>{const [fn,ms]=queue.shift();now+=ms;fn();return fn;};
  const change=hidden=>{wake.hidden=hidden;wake.dispatchEvent(new Event('visibilitychange'));};
  c.start();
  for(let i=1;i<hiddenAt;i++)fire();
  const word=el.textContent;
  if(navigation)page.dispatchEvent(new Event("pagehide"));
  if(scenario!=="pagehide-first")wake.hidden=true;
  const old=fire();
  change(true);
  assert.equal(c.mode,'countdown');assert.equal(el.textContent,word);
  assert.deepEqual(seen,[]);assert.equal(queue.length,0);
  now+=65000;
  if(navigation){
    if(scenario!=='pageshow-hidden')wake.hidden=false;
    page.dispatchEvent(new Event('pageshow'));
    if(wake.hidden)assert.equal(c.mode,'countdown');
    else {c.loop(now);assert.deepEqual(seen,[now]);}
    page.dispatchEvent(new Event('pageshow'));
  }
  change(false);change(false);
  for(let i=hiddenAt;i<4;i++)fire();
  c.loop(now);
  assert.deepEqual(seen,[now]);assert.equal(c.startAt,now);
  assert.equal(c.mode,'play');assert.equal(queue.length,0);
  c.pause();now+=400;c.resume();change(false);
  assert.equal(c.startAt,now);assert.equal(seen.length,1);
  c.start();old();assert.equal(c.mode,'countdown');assert.equal(el.textContent,'3');
  for(let i=0;i<4;i++)fire();
  c.loop(now);
  assert.equal(seen.length,2);assert.equal(queue.length,0);
});

for(const fault of ['no frame','width','height','covered','transparent','outside','pagehide'])test('first usable hand area: '+fault,()=>{
  const page=new EventTarget(),doc=new EventTarget(),queue=[],seen=[],finished=[];
  let now=100;
  const noop=()=>{},el={classList:{add:noop,remove:noop},style:{}};
  const c={window:page,document:doc,home:el,nameScreen:el,result:el,pauseBox:el,count:el,playerEl:el,
    copyStatus:{},mode:"home",objects:[],fx:{},app:{dataset:{}},W:390,H:844,G:60,msg:el,msgTimer:0,
    clearToraResultFile:noop,playEffect:noop,lockResultActions:noop,hud:noop,add:noop,say:noop,unlockSound:noop,
    performance:{now:()=>now},setTimeout:(fn,ms)=>queue.push([fn,ms]),clamp:(n,a,b)=>Math.max(a,Math.min(n,b)),
    playStartHandoff:{record:()=>seen.push(now)},finish:()=>finished.push(now)};
  const rect=board(c);
  const part=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
  vm.runInNewContext(part('let playCountdownEpoch=','function rank()')+
    part('function loop(t)','function bind(el,fn)')+part('function placePlayer()','function remove(o)'),c);
  const touch=()=>c.down({target:c.game,preventDefault:noop,touches:[{clientX:150,clientY:21}]});
  c.start();
  for(const ms of [720,720,720,520]){
    const [fn,t]=queue.shift();assert.equal(t,ms);now+=t;fn();
  }
  if(fault==='width')rect.right=0;
  if(fault==='height')rect.bottom=0;
  if(fault==='outside')rect.top=850;
  if(fault==='covered')doc.elementFromPoint=()=>el;
  if(fault==='transparent')c.getComputedStyle=()=>({visibility:'visible',opacity:'0'});
  if(fault==='pagehide')page.dispatchEvent(new Event('pagehide'));
  if(fault!=='no frame')c.loop(now);
  touch();
  now+=65000;
  if(fault==='no frame')doc.hidden=true;
  c.loop(now);
  assert.deepEqual({starts:seen.length,finished:finished.length,hand:!!c.player?.visible},
    {starts:0,finished:0,hand:false});
  board(c);
  page.visualViewport={offsetLeft:140,offsetTop:10,width:72,height:45};
  doc.elementFromPoint=(x,y)=>x>140&&x<212&&y>10&&y<55?c.game:null;
  doc.hidden=true;page.dispatchEvent(new Event('pageshow'));c.loop(now);
  assert.equal(seen.length,0);
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));now+=250;c.loop(now);
  assert.deepEqual(seen,[now]);assert.equal(c.startAt,now);assert.equal(c.elapsed,0);
  touch();assert.equal(c.player.visible,true);assert.equal(c.player.x,150);
  now+=100;c.loop(now);assert.equal(c.elapsed,.1);assert.equal(seen.length,1);
});
