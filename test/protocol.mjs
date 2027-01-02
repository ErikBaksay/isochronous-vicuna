import fs from 'fs'; import assert from 'assert'; import vm from 'vm';
const src = ['core','sim'].map(f => fs.readFileSync(new URL(`../src/${f}.js`, import.meta.url),'utf8')).join('') + ';({SCENES,SimRing,Ring,Bundles,parseMany,decode,answerChallenge,REQ,hex,unhex,validateBatch,parseLive,makeClock,analyse,le,F,toCsv,fromCsv,stepsPerMinute,estimateStages,sleepModel,sleepInput,modelStages,modelNights,offset,dayId,dayStart,addZone,makePlace,zoneRows,slots,worn,outlook,signs})';
const M = vm.runInThisContext(src); const {hex,unhex,REQ}=M; let n=0; const eq=(a,b,m)=>{assert.deepStrictEqual(JSON.parse(JSON.stringify(a)),b,m);n++};
// vectors from open_oura's own tests
eq(hex(await M.answerChallenge(unhex('4431967d8bacc2659743142b68391d9a'),unhex('0e2d6a0a08c99b4365f458e6e97382'))),'a38a8772d3acb6db5c2b516dd56987c8');
eq(hex(REQ.time(1700000000,2)),'120900f153650000000002'); eq(hex(REQ.time(1700000000,-6)),'120900f1536500000000fa');
eq(hex(REQ.events(0,8)),'10090000000008ffffffff'); eq(hex(REQ.eventsExt(1234,65535)),'2f0c410008e2010000000000ffff');
eq(hex(REQ.featMode(2,3)),'2f03220203'); eq(hex(REQ.featSub(2,2)),'2f03260202'); eq(hex(REQ.serial()),'1803080010');
eq(M.parseMany(unhex('0d0639000000360f290100')).map(p=>p.tag),[13,41]);
const B=new M.Bundles(); const bun=M.parseMany(unhex('2fa343a000e57e13b4afb6c604ca0000d32c00a243b63b27ce5400217f0f01cc16b71956f3385f8533c75a54255d4708bdbe013daf114d15f47e10e72eac9555133d255451a806516b3f00117f0f01a82ead954f9b3f59874fc8656449114608fd0bcf0bb80bdd0cd74709e1af013ab8054f10029d7e10c22d8c1e30db572ac21bcb055f963c6cbf7f0f014755b44b5102544b4150cd5a6b2450470983bd013cd0ec600b01'))[0];
eq(B.push(bun.p.slice(1)).map(e=>hex([e.tag,e.b.length+4,...M.le(e.ds,4),...e.b])),["7e123c60ba00ca0000d32c00a243b63b27ce5400","7f123d60ba00cc16b71956f3385f8533c75a5425","47093061ba003daf114d15","7e126c61ba00ac9555133d255451a806516b3f00","7f126d61ba00a82ead954f9b3f59874fc8656449","460a7b61ba00cf0bb80bdd0c","470a5c62ba003ab8054f1002","7e129662ba008c1e30db572ac21bcb055f963c6c","7f129762ba004755b44b5102544b4150cd5a6b24","470a8863ba003cd0ec600b01"]);
const S=new M.Bundles(); eq(S.push(unhex('0600aa')).length,0); eq(S.push(unhex('430364bbcc'))[0].ds,1);
eq(M.decode(0x80,unhex('9d09940b9d0d9a099a09a62e946e')).ibi[0],1257);
eq(M.decode(0x46,unhex('1c0dec0b8d0aa90e1f0dae0c9c0c')).temps[3],37.53); eq(M.decode(0x46,unhex('ff7f')),null);
eq(M.decode(0x76,unhex('74376100e6366500')),{start:6371188,end:6633190}); eq(M.decode(0x42,unhex('4fd2376a0000000000')).unix,1782043215);
eq(M.decode(0x72,unhex('b1004601f0001e003e000200')).acm.slice(0,2),[.6941,1.2745]);
eq(M.decode(0x6a,[104,253,16,8,112,100,3,1,0,128]),{hr:52,breath:14,moves:3,state:1}); eq(M.decode(0x50,[3,10,128,144]).met,[1,12.8,16]);
eq(M.parseLive(M.parseMany(unhex('2f0f280201020000dd1200000000420c7f'))[0]),{ibi:733,bpm:81}); eq(M.parseLive(M.parseMany(unhex('2f0f280201020000b62300000000420c7f'))[0]),null);
let v=M.validateBatch([{ds:6906620},{ds:2390248269},{ds:3970646416}],6906561); eq([v.events.length,v.max,v.rejected],[1,6906620,2]);
v=M.validateBatch([{ds:7},{ds:160520000},{ds:160520010}],0); eq([v.events.length,v.rejected],[2,1]);
// no destructive request exists
assert(!Object.values(REQ).some(f=>f.length===0&&[0x1a,0x2b,0x03].includes(f()[0]))); n++;
for (const ext of [false,true]) {
  const sim=new M.SimRing({ext}); // many events share one time across the 255 boundary
  const at=sim.events[250].ds; for(let i=0;i<20;i++) sim.events.push({ds:at,tag:0x43,b:Uint8Array.of(i)}); sim.events.sort((a,b)=>a.ds-b.ds);
  const ring=new M.Ring(sim,()=>{},60), key=unhex('00112233445566778899aabbccddeeff');
  await assert.rejects(ring.login(key),e=>e.auth===2); eq(await ring.installKey(key),0); await ring.login(key); eq(await ring.battery(),87);
  await assert.rejects(ring.login(unhex('ff'.repeat(16))),e=>e.auth===1); await ring.login(key);
  await ring.setTime(); const db=new Map(); let cur=0;
  const save=(ev,next)=>{for(const e of ev)db.set(e.ds+'/'+e.tag+'/'+hex(e.b),e);cur=next};
  const r=await ring.drain(0,save); eq(db.size,new Set(sim.events.map(e=>e.ds+'/'+e.tag+'/'+hex(e.b))).size,'all events, ext='+ext);
  const again=await ring.drain(r.cursor,save); eq(again.total,0);
  const ev=[...db.values()], clock=M.makeClock(ev.filter(e=>e.tag===0x42).map(e=>({ds:e.ds,unix:M.decode(0x42,e.b).unix})));
  assert(Math.abs(clock(sim.now())-Date.now()/1000)<2); const a=M.analyse(ev,clock); assert(a.nights.length>=3&&a.nights[0].low>40&&a.nights[0].hrv>30&&a.nights[0].spo2>90); n+=2;
  console.log('ext',ext,db.size,'events',{...a.nights[0],hr:0,lines:Object.keys(a.nights[0].lines).join()});
  const sent=sim.sent.length, ac=new AbortController(), beats=[]; const L=ring.live(b=>beats.push(b.bpm),ac.signal); await new Promise(r=>setTimeout(r,2600)); ac.abort(); await L; assert(beats.length>=1); eq(sim.modes[2],1); eq(sim.sent.slice(sent,sent+4),['160102','1c01bf','2f03220203','2f03260202']); sim.close();
}
// steps, stages, and the export file read back
eq([1,1.5,3,20].map(M.stepsPerMinute),[0,0,100,172]);
{
  const sim=new M.SimRing({nights:6}), clock=ds=>sim.t0+ds/10, a=M.analyse(sim.events,clock), t=a.nights[0];
  assert(a.nights.length>=5); assert(a.nights.every(x=>/^[0-3]+$/.test(x.stages)&&x.hr.length>60)); n+=2;
  const part=s=>[...t.stages].filter(c=>c===s).length/t.stages.length; assert(part('0')>.05&&part('1')>.2&&part('2')>.05&&part('3')<.3); n++;
  assert(!t.stages.slice(0,12).includes('2'),'no REM in the first hour'); n++;
  eq(M.estimateStages({start:0,end:28800},[],[],[]),null); // no data, no guess
  const full=[...a.days.values()][1]; assert(full.steps>2000&&full.steps<30000&&full.active>30); n++;
  const rows=sim.events.map(e=>({ds:e.ds,tag:e.tag,h:hex(e.b)})), back=M.fromCsv(['time_utc,ring_time,type,bytes',...M.toCsv(rows,clock)].join('\r\n')+'\r\n');
  eq([back.bad,back.parts.length],[0,1]); eq(back.parts[0].rows,rows); const c2=M.makeClock(back.parts[0].anchors); assert(rows.every(r=>Math.abs(c2(r.ds)-clock(r.ds))<.2)); n++;
  const day=864000, two=[...M.toCsv([{ds:5,tag:0x43,h:'aa'},{ds:9*day,tag:0x43,h:'bb'}],ds=>1.7e9+ds/10),...M.toCsv([{ds:7,tag:0x43,h:'cc'}],ds=>1.71e9+ds/10),'broken,line'];
  const p=M.fromCsv(['time_utc,ring_time,type,bytes',...two].join('\n')); eq([p.bad,p.parts.map(x=>x.rows.length)],[1,[2,1]]);
  assert.throws(()=>M.fromCsv('a,b,c\n1,2,3')); n++;
}
// the sleep model: the page gets exactly what the original program gives for the same made-up night (third_party/sleep/examples/stage.rs)
{
  const wasm=fs.readFileSync(new URL('../src/sleep.wasm',import.meta.url)), model=await M.sleepModel(wasm); let s=7; const rnd=()=>(s=s*16807%2147483647)/2147483647;
  const t0=1.76e12, end=t0+4*36e5, beats=[], moves=[], temps=[], part=t=>'WLDDLRLDLRRL'[Math.floor((t-t0)/12e5)]; let drift=0, turn=0;
  for(let t=t0;t<end;){const k=part(t); turn+=1.4+(k==='R'?rnd()-.5:0); drift=drift*.94+(rnd()-.5)*({D:6,L:14,R:34,W:60})[k]; const v=Math.round(({D:1160,L:1080,R:1000,W:860})[k]+({D:42,L:28,R:16,W:12})[k]*Math.sin(turn)+drift); beats.push(t,v,50+Math.floor(rnd()*9)); t+=v;}
  for(let t=t0;t<end;t+=30000){const big=rnd()<({D:0,L:.03,R:.05,W:.8})[part(t)], m=x=>Math.floor(x*1e4)/1e4; moves.push(t,...(big?[.09,.6,.1,2,18,4]:[.002,.005,.003,.03,.2,.05]).map(x=>m(x*(.5+rnd())))); temps.push(t,m(34+rnd()*.3));}
  const list=Float64Array.from([t0,end,-1,-1,-1,beats.length/3,moves.length/7,temps.length/2,...beats,...moves,...temps]); if(process.env.NIGHT) fs.writeFileSync(process.env.NIGHT,new Uint8Array(list.buffer));
  const out=await model(list); eq(`${out.first*1000} ${out.steps.join('')}`,'1759999980000 444444444444444444444444444444444444444444222222222222222222222221111111111111111112222222222222222222221111111111111111111111111111111111111111111111111111111124222222222222222222222222222221222221222222223333333333333333333333333333333333222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222223333333333333333333333333333333333333333333333333333333333333333333333333333333332222222222222222222222222222222222222');
  eq(await model(Float64Array.of(1,2,3)),null); eq((await model(list)).steps.length,out.steps.length); // bad input does no harm
  const sim=new M.SimRing({nights:3}), clock=ds=>sim.t0+ds/10, a=M.analyse(sim.events,clock), n0=a.nights[0], guess=n0.stages; eq(await M.modelNights(a.nights,a.raw,clock,model),['done',...a.nights.slice(1).map(()=>'too little movement')]);
  assert(n0.stages!==guess&&/^[0-3]+$/.test(n0.stages)&&n0.stages.length===guess.length&&!a.nights[1].spent); assert(Math.abs(n0.spent.reduce((x,y)=>x+y)-(n0.end-n0.start))<=1); n+=2;
  assert([...guess].filter((c,i)=>c===n0.stages[i]).length/guess.length>.6,'the made-up night has the stages it was made with'); n++;
  const again=M.analyse(sim.events,clock); eq((await M.modelNights(again.nights,again.raw,clock,()=>assert.fail('worked out twice'),a.nights))[0],'kept'); eq(again.nights[0].spent,n0.spent);
  const bad=M.analyse(sim.events,clock); eq((await M.modelNights(bad.nights,bad.raw,clock,async()=>null))[0],'failed'); eq(bad.nights[0].stages,guess); // no model: the estimate stays
  eq(M.modelStages({start:0,end:7200},{first:300,steps:[...Array(10).fill(1),...Array(4).fill(4),...Array(6).fill(3),...Array(210).fill(2)]}),{stages:'303'+'1'.repeat(21),spent:[300,6300,180,420]});
}
// local time: each moment on the clock of the place where it happened
{
  const SK='Europe/Bratislava', BG='Europe/Sofia', u=x=>Date.parse(x)/1000, z=(b,h)=>M.decode(0x42,unhex(h)).zone;
  eq([z(0,'4fd2376a0000000000'),z(0,'4fd2376a0000000002'),z(0,'4fd2376a00000000fa'),z(0,'4fd2376a70686f6e65'),z(0,'4fd2376a')],[null,60,-180,null,null]);
  eq([M.offset(SK,u('2026-12-26T12:00Z')),M.offset(SK,u('2026-07-01T12:00Z')),M.offset(SK,u('2026-03-29T00:59Z')),M.offset(SK,u('2026-03-29T01:00Z')),M.offset('Asia/Kathmandu',1.7e9),M.offset(-210,0)],[3600,7200,3600,7200,20700,-12600]);
  eq([M.dayId(u('2026-12-26T22:30Z'),SK),M.dayId(u('2026-12-26T22:30Z'),BG)],['2026-12-26','2026-12-27']);
  eq(['2026-03-29','2026-10-25'].map(d=>M.dayStart(d,SK)),[u('2026-03-28T23:00Z'),u('2026-10-24T22:00Z')]);
  const say=(...l)=>l.reduce((a,[t,zone,you])=>M.addZone(a,u(t),zone,you),[]), night=[u('2026-12-26T22:00Z'),u('2026-12-27T06:00Z')], of=(...l)=>M.makePlace(say(...l)).night(...night);
  eq(of(['2026-12-26T08:00Z',SK],['2026-12-27T14:00Z',BG]),SK); // slept, flew, then opened the app
  eq(of(['2026-12-26T08:00Z',SK],['2026-12-27T06:40Z',BG]),BG); // flew, slept, opened the app on waking
  eq(of(['2026-12-26T08:00Z',60],['2026-12-27T06:30Z',60],['2026-12-27T08:30Z',BG]),60); // the ring's own record
  eq(of(['2026-12-27T14:00Z',BG]),BG); eq(of(['2026-12-27T14:00Z',BG],['2026-12-26T22:00Z',SK,true]),SK); // nothing known, then set by hand
  const p=M.makePlace(say(['2026-12-27T14:00Z',BG],['2026-12-26T22:00Z',SK,true])); eq([p.at(u('2026-12-20T00:00Z')),p.at(u('2026-12-27T13:59Z')),p.at(u('2026-12-27T14:00Z'))],[SK,SK,BG]);
  eq(say(...Array.from({length:9},(_,i)=>[`2026-12-0${i+1}T08:00Z`,i<5?SK:BG])).map(x=>[new Date(x.t*1000).getUTCDate(),x.zone]),[[1,SK],[5,SK],[6,BG],[9,BG]]);
  const log=say(['2026-12-26T08:00Z',60],['2026-12-26T22:00Z',SK,true],['2026-12-27T14:00Z',BG]), f=M.fromCsv(['time_utc,ring_time,type,bytes',...M.zoneRows(log),'2026-12-27T14:00:00.000Z,,zone,Nowhere/Here'].join('\n'));
  eq([f.bad,f.zones.map(x=>x.you?x:{t:x.t,zone:x.zone})],[1,log]);
}
// the battery level inside the ring's notes (vector from open_oura), and nothing made of the notes that are not understood
eq(M.decode(0x61,unhex('245f6810')),{battery:95}); for (const x of ['24ff6810','245f0000','255f6810','245f','']) eq(M.decode(0x61,unhex(x)),null);
{
  // temperature counts only while the ring is on a finger: near a pulse, or by its warmth on days without a daytime pulse
  const T=1_760_000_000, place={day:t=>t<T+86400?'a':'b'}, hr=[[T,60],[T+600,62]], days=new Set(['a']);
  const kept=(...l)=>M.worn(l,hr,days,place).map(x=>x[0]-T);
  eq(kept([T+300,33],[T+900,24],[T+3000,24],[T+3000,33],[T+9000,33],[T+300,19],[T+300,45]),[300,900,3000]); eq(kept([T+90000,33],[T+90000,24]),[90000]); eq(M.worn([[T,33]],[],new Set(),place).length,1);
  eq(M.slots([[T,33],[T+1,35],[T+2,20],[T+900,34]]).map(x=>x[1]),[33,34]);
  // battery: two runs with one charge between, a level that stands still, and too little to say anything
  const run=(from,top,n)=>Array.from({length:n},(_,i)=>[T+from+i*21600,top-i*4]), two=[...run(0,60,8),...run(8*21600,100,5)];
  const o=M.outlook(two,two.at(-1)[0]); eq([Math.round(o.perDay),+o.left.toFixed(1),o.charged],[16,5.3,{t:T+8*21600,to:100}]);
  eq(M.outlook(two,two.at(-1)[0]+86400*30).left,0); eq(M.outlook([],T),null); eq(M.outlook([[T,80]],T),null); eq(M.outlook([[T,80],[T+90000,80]],T),null); eq(M.outlook(run(0,60,8),T+2e5).charged,null);
}
{
  // what the new screens are drawn from, on two weeks of a made-up ring
  const sim=new M.SimRing({nights:14}), r=M.analyse(sim.events,ds=>sim.t0+ds/10), all=sim.events.filter(e=>e.tag===0x46).length; assert(all>500);
  assert(r.skin.length>300&&r.skin.every(x=>x[1]>=20&&x[1]<=42)); n++;
  for (const [id,d] of r.days) { assert(Math.abs(d.hours.reduce((a,b)=>a+b,0)-d.steps)<=12&&d.hours.length===24,id); if (d.skin) assert(d.skin[0]<=d.skin[1]&&d.skin[1]<=d.skin[2]); } n++;
  assert([...r.days.values()].filter(d=>d.skin).length>=12); n++;
  for (const x of r.nights) for (const [k,l] of Object.entries(x.lines)) assert(l.length===Math.floor((x.end-x.start)/300)&&l.some(v=>v!=null)&&l.every(v=>v==null||Number.isFinite(v)),k); n++;
  assert(r.nights.filter(x=>['hrv','breath','temp','moves'].every(k=>x.lines[k])).length>=12); n++;
  assert(M.outlook(r.power,r.power.at(-1)[0]).perDay>5); n++;
}
{
  // early warning: quiet on normal nights, quiet while learning, and clear when several readings are off together
  const day=i=>new Date(Date.UTC(2026,2,20)-i*864e5).toISOString().slice(0,10), base=Array.from({length:30},(_,i)=>({day:day(i),temp:34.5+(i%3-1)*.1,low:50+i%3-1,breath:14+(i%3-1)*.2,hrv:45+(i%5-2)*2})), lv=(...odd)=>M.signs(base.map((x,i)=>({...x,...odd[i]})),0).level;
  eq(lv(),0); eq(M.signs(base.slice(0,14),0).level,null); eq(M.signs(base.slice(0,14),0).known,13); eq(M.signs(base.slice(0,15),0).level,0); eq(M.signs([],0).level,null); eq(M.signs(base,-1).level,null);
  eq(lv({temp:35.6,low:60,breath:16.5,hrv:25}),2); eq(lv({temp:35.1,low:55}),1); eq(lv({low:54.2}),0); eq(lv({temp:36}),0); eq(lv({temp:36},{temp:36}),1);
  eq(lv({temp:33,low:42,breath:12,hrv:80}),0); // the other direction is no sign
  eq(lv({temp:null,low:null,breath:null,hrv:null}),null); eq(lv({temp:36,low:null,breath:null,hrv:25}),1);
  const gap=base.map((x,i)=>i?{...x,day:day(i+60)}:x); eq(M.signs(gap,0).level,null); // nights from long ago do not count as usual
  // sick nights do not become the usual: after 26 of them a sick night still stands out, and without marking it does not
  const ill=base.map((x,i)=>i<26?{...x,temp:x.temp+1.2,low:x.low+12}:x).concat(base.map((x,i)=>({...x,day:day(i+30)}))), skip=d=>d>=day(25); eq(M.signs(ill,0).level,0); eq(M.signs(ill,0,skip).level,1); eq(M.signs(base,0,()=>true).known,0);
  for (const scene of ['steady','short','sick']) { const sim=new M.SimRing({scene,nights:45}), N=M.analyse(sim.events,ds=>sim.t0+ds/10).nights, l=N.map((_,i)=>M.signs(N,i).level); assert(scene==='sick'?l[0]===2&&l.slice(3).every(x=>!x):l.every(x=>!x),`${scene} ${l}`); n++; }
}
// every demo scenario makes sense at any time of day, and none shows anything from the future
const Real=Date; for (const h of [.2,3,7,12,23.9]) for (const scene of Object.keys(M.SCENES)) {
  const at=new Real(2026,2,18).getTime()+h*36e5; globalThis.Date=class extends Real{constructor(...a){a.length?super(...a):super(at)} static now(){return at}};
  try {
    const sim=new M.SimRing({scene,nights:14}), r=M.analyse(sim.events,ds=>sim.t0+ds/10), what=`${scene} at ${h}`;
    assert(sim.events.length>50&&sim.events.every(e=>sim.t0+e.ds/10<=at/1000+1),what); assert(r.nights.every(x=>x.end<=at/1000&&x.low>35&&x.low<90),what);
    assert(scene==='first'?!r.nights.length:r.nights.length>=(scene==='gaps'?4:12),`${what}: ${r.nights.length} nights`); assert(h<12||scene==='first'||r.nights.some(x=>x.end>at/1000-86400),what); n++;
  } finally { globalThis.Date=Real; }
}
console.log(n,'checks passed');
