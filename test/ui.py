"""Runs the built index.html in Chrome with a fake Bluetooth ring. Needs: pip install playwright, and Chrome.
Runs everything. `ui.py demo` or `ui.py ring` runs one half, so both can run side by side."""
import http.server,os,sys,threading,time
PART=sys.argv[1:] or ['demo','ring']
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
from playwright.sync_api import sync_playwright
os.makedirs('shots',exist_ok=True)
class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(s,*a,**k): super().__init__(*a,directory='.',**k)
    def log_message(s,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),Q); threading.Thread(target=srv.serve_forever,daemon=True).start()
U=f'http://localhost:{srv.server_port}/index.html'
MOCK=open('src/sim.js').read()+open('src/core.js').read()+'''
;(()=>{ const sim=window.__sim=new SimRing({history:true}); sim.flaky=2;
const mk=(u,props)=>{const c=new EventTarget();c.uuid=u;c.properties=props;c.startNotifications=async()=>{ if(sim.flaky-->0){const e=new DOMException('GATT Error: Not paired','NetworkError');throw e;} };
 c.writeValueWithResponse=async b=>{const f=new Uint8Array(b); if(f.length>20) throw new Error('too long'); return sim.write(f)}; return c;};
const w=mk('98ed0002-a541-11e4-b6a0-0002a5d5c51b',{write:true}), n=mk('98ed0003-a541-11e4-b6a0-0002a5d5c51b',{notify:true});
sim.onframe=f=>{n.value=new DataView(f.buffer.slice(f.byteOffset,f.byteOffset+f.byteLength));n.dispatchEvent(new Event('characteristicvaluechanged'))};
const d=window.__dev=new EventTarget(); d.gatt={connected:false,connect:async()=>{d.gatt.connected=true;return {get connected(){return d.gatt.connected},getPrimaryService:async()=>({getCharacteristics:async()=>[w,n]})}},disconnect(){ if(d.gatt.connected){d.gatt.connected=false;d.dispatchEvent(new Event('gattserverdisconnected'))}}};
Object.defineProperty(navigator,'bluetooth',{value:{requestDevice:async o=>{window.__opts=o;return d}}}); })();'''
MOCK='(()=>{'+MOCK+'})();'
with sync_playwright() as p:
    b=p.chromium.launch(channel='chrome'); errs=[]
    def page(w,h,dark=False,mock=False,url=U):
        c=b.new_context(viewport={'width':w,'height':h},color_scheme='dark' if dark else 'light',accept_downloads=True,has_touch=True)
        g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e))); g.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
        if mock: g.add_init_script(MOCK)
        g.goto(url); return g
    tab=lambda g,t: g.click(f'nav >> text={t}')
    fits=lambda g: g.evaluate('document.documentElement.scrollWidth<=innerWidth')
    # the page forbids eval, so Playwright's own wait_for_function cannot run here
    def until(g,js,s=15):
        end=time.time()+s
        while not g.evaluate(js): assert time.time()<end,js; time.sleep(.1)
    def drawn(g,name): until(g,"!!document.querySelector('main canvas.on')"); g.wait_for_timeout(600); g.screenshot(path=f'shots/{name}.png'); assert fits(g),name
    for name,w,h in (('tablet',1280,800),('phone',390,844)) if 'demo' in PART else ():
        g=page(w,h,url=U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000)
        g.wait_for_selector('text=Steps'); drawn(g,f'demo-{name}-today')
        tab(g,'Sleep'); g.wait_for_selector('text=Sleep stages, estimate'); drawn(g,f'demo-{name}-sleep'); t=g.inner_text('.top'); g.click('[aria-label="Previous night"]'); assert g.inner_text('.top')!=t
        tab(g,'Trends'); assert g.locator('.bar').count()==7; drawn(g,f'demo-{name}-week'); g.click('text=Month'); assert g.locator('.bar').count()==30; g.click('text=Year'); assert g.locator('.day').count()==12
        g.click('text=Week'); g.locator('.bar').nth(3).click(); g.wait_for_selector('text=Asleep about')
        tab(g,'Ring'); drawn(g,f'demo-{name}-ring')
    if 'demo' in PART:
        tab(g,'Today'); g.click('text=Measure pulse'); until(g,"+document.querySelector('#live h1').textContent>40"); g.screenshot(path='shots/live.png'); g.click('text=Stop measuring'); g.wait_for_selector('#live',state='detached',timeout=20000)
        g.click('text=Measure pulse'); g.wait_for_selector('#live'); g.wait_for_timeout(300); g.go_back(); g.wait_for_selector('#live',state='detached',timeout=20000); assert g.url.endswith('#demo')
        # no bluetooth, like iPhone
        c=b.new_context(viewport={'width':390,'height':844}); g=c.new_page(); g.add_init_script("Object.defineProperty(Navigator.prototype,'bluetooth',{value:undefined})"); g.goto(U); g.wait_for_selector('text=This browser cannot use Bluetooth'); g.click('button:has-text("Look around")'); g.wait_for_selector('text=Synced.',timeout=30000)
    if 'ring' in PART:
        # full real-bluetooth path with a fake adapter, first pairing attempt fails like Android does
        g=page(800,1280,mock=True); g.screenshot(path='shots/setup.png'); g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
        assert g.is_disabled('text=Install key and sync')
        with g.expect_download() as d: g.click('text=Save key file')
        key=open(d.value.path()).read().strip(); assert len(key)==32
        g.screenshot(path='shots/setup2.png'); a,m=(g.locator(x).bounding_box() for x in ('text=Install key and sync','#msg')); assert m is None or m['y']+m['height']<=a['y'],'message covers the button'
        g.click('text=Install key and sync'); g.wait_for_selector('text=Synced.',timeout=60000)
        assert g.evaluate("__sim.constructor && Array.from(__sim.key,x=>x.toString(16).padStart(2,'0')).join('')")==key
        print('modes',g.evaluate('__sim.modes'), 'filters',g.evaluate('JSON.stringify(__opts)'))
        sent=g.evaluate('__sim.sent'); print(len(sent),'requests; first ops',sorted({s[:2] for s in sent})); assert not any(s[:2] in('1a','2b','03') for s in sent)
        tab(g,'Ring'); lg=g.evaluate("document.querySelector('#log').textContent"); assert key not in lg and 'DEMO0000' not in lg; print(lg)
        tab(g,'Sleep'); g.wait_for_selector('text=In bed,'); night=g.inner_text('.page')
        tab(g,'Ring'); assert g.locator('[role=switch]:checked').count()==3
        with g.expect_download() as d: g.click('text=Export data')
        csv=d.value.path(); print(open(csv).read()[:160]); g.wait_for_selector('text=records exported')
        g.evaluate('__dev.gatt.disconnect()'); g.wait_for_selector('text=Connect and sync'); g.click('text=Connect and sync'); g.wait_for_selector('text=Synced.',timeout=30000); print(g.inner_text('#msg'))
        g.screenshot(path='shots/after.png',full_page=True)
        # stored data survives a reload, and works without internet once the page was open
        g.evaluate('navigator.serviceWorker.ready.then(()=>1)'); until(g,"caches.open('ring-app').then(c=>c.match('./')).then(r=>!!r)")
        g.context.set_offline(True); g.reload(); tab(g,'Sleep'); g.wait_for_selector('text=In bed,'); assert g.inner_text('.page')==night
        g.context.set_offline(False)
        # data saved by the first version of the app has no list of rings, no days and no stages: they are worked out on opening
        g.evaluate("""DB.tx(['meta','nights'],'readwrite',t=>{for(const k of ['pids','days','analysis'])t.objectStore('meta').delete(k);t.objectStore('nights').clear()})""")
        g.reload(); tab(g,'Sleep'); g.wait_for_selector('text=In bed,'); assert g.inner_text('.page')==night
        # the exported file rebuilds the same nights in an empty browser, twice without doubling anything
        f=page(800,1280); f.wait_for_selector('text=Connect ring'); assert f.is_hidden('nav')
        for _ in range(2):
            with f.expect_file_chooser() as c: f.click('text=Import data')
            c.value.set_files(csv); f.wait_for_selector('text=records imported',timeout=30000); tab(f,'Sleep'); f.wait_for_selector('text=In bed,'); got=f.inner_text('.page'); assert got==night,(got,night)
            tab(f,'Ring'); f.wait_for_selector('text=Connect ring')
            f.evaluate("say('')")
        with f.expect_file_chooser() as c: f.click('text=Import data')
        c.value.set_files('README.md'); f.wait_for_selector('#msg:has-text("not a file exported by this app")')
        # a ring that was worn by day only
        e=page(390,844); e.wait_for_selector('text=Connect ring'); e.evaluate("""async()=>{const s=new SimRing({history:true}); await adopt({pid:1,key:'00'.repeat(16)}); const ev=s.events.filter(e=>[0x80,0x50].includes(e.tag));
          await DB.tx(['events','anchors'],'readwrite',t=>{for(const e of ev)t.objectStore('events').put({pid:1,ds:e.ds,tag:e.tag,h:hex(e.b)});t.objectStore('anchors').put({pid:1,ds:0,unix:s.t0})}); await DB.set('analysis',0)}""")
        e.reload(); e.wait_for_selector('text=Wear the ring to bed'); e.wait_for_selector('text=Last pulse'); drawn(e,'first-day'); assert e.evaluate("DB.get('days').then(d=>Object.keys(d).length)")>2
        for t in ('Sleep','Trends'): tab(e,t); drawn(e,f'first-{t}')
        # network is blocked by the page itself
        r=g.evaluate("fetch('https://example.com').then(()=>'LEAK',e=>'blocked')"); assert r=='blocked'
    print('page errors:',errs); b.close(); assert not [x for x in errs if 'example.com' not in x]
