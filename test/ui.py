"""Runs the built index.html in Chrome with a fake Bluetooth ring. Needs: pip install playwright, and Chrome.
Runs everything. `ui.py demo`, `fit`, `scenes`, `ring`, `travel`, `moves`, `model` or `walk` runs one part, so they can run side by side."""
import http.server,os,re,sys,threading,time
PART=sys.argv[1:] or ['demo','fit','scenes','ring','travel','moves','model','walk']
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
    zone='Etc/GMT%+d'%(time.gmtime().tm_hour-14)  # always early afternoon, so today has data at any hour the tests run
    def page(w,h,dark=False,mock=False,url=U,zone=zone):
        c=b.new_context(viewport={'width':w,'height':h},color_scheme='dark' if dark else 'light',accept_downloads=True,has_touch=True,timezone_id=zone)
        g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e))); g.on('console',lambda m:errs.append(m.text) if m.type=='error' else None)
        if mock: g.add_init_script(MOCK)
        if not zone: g.fly=lambda to,cdp=c.new_cdp_session(g): (cdp.send('Emulation.setTimezoneOverride',{'timezoneId':''}),cdp.send('Emulation.setTimezoneOverride',{'timezoneId':to})); g.fly('Europe/Bratislava')
        g.goto(url); return g
    tab=lambda g,t: g.click(f'nav >> text={t}')
    fits=lambda g: g.evaluate('document.documentElement.scrollWidth<=innerWidth')
    # the page forbids eval, so Playwright's own wait_for_function cannot run here
    def until(g,js,s=15):
        end=time.time()+s
        while not g.evaluate(js): assert time.time()<end,js; time.sleep(.1)
    def drawn(g,name): until(g,"!!document.querySelector('main .mat')&&document.fonts.status==='loaded'&&document.fonts.check('30px \"Young Serif\"')"); g.wait_for_timeout(600); g.screenshot(path=f'shots/{name}.png'); assert fits(g),name
    # a card opens its page, and both the cross and Android's back button return to the day
    card=lambda g,n: (g.click(f'[data-card={n}]'),g.wait_for_selector('.close'))
    def back(g): g.click('.close'); g.wait_for_selector('.wallet'); g.wait_for_timeout(500)
    for name,w,h in (('tablet',1280,800),('phone',390,844)) if 'demo' in PART else ():
        g=page(w,h,url=U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000)
        g.wait_for_selector('text=Steps'); drawn(g,f'demo-{name}-today')
        tab(g,'Sleep'); g.wait_for_selector('text=Sleep stages, estimate'); drawn(g,f'demo-{name}-sleep'); t=g.inner_text('.top'); g.click('[aria-label="Previous night"]'); assert g.inner_text('.top')!=t
        # any day can be opened, with the arrows or the calendar, and Sleep follows
        tab(g,'Today'); now=g.inner_text('#when'); assert now.startswith('Today,') and g.is_disabled('[aria-label="Next day"]'); g.click('[aria-label="Previous day"]'); g.wait_for_selector('#when:has-text("Yesterday")'); drawn(g,f'demo-{name}-yesterday'); card(g,'Pulse'); g.wait_for_selector('text=Typical pulse'); assert g.locator('.line').count()==2
        g.click('text=Heart rate by hour'); assert g.locator('tbody tr').count()>=20; g.click('text=Heart rate by hour'); assert not g.locator('text=Measure pulse').count(); back(g); assert g.inner_text('#when').startswith('Yesterday')
        for k in ('Steps','Variability','Temperature'): v=g.inner_text(f'[data-card={k}] .serif'); card(g,k); assert g.inner_text('main h1')==v; assert g.locator('.col').count()>=5; drawn(g,f'demo-{name}-{k.lower()}'); g.go_back(); g.wait_for_selector('.wallet'); g.wait_for_timeout(500)
        # a night's value opens into its curve, bars answer the finger, and every curve can be read as a table
        g.click('[aria-label="Back to today"]'); tab(g,'Sleep'); r=g.locator('.rows details'); assert r.count()>=4; r.first.locator('summary').click(); g.wait_for_selector('.rows details[open] .line'); drawn(g,f'demo-{name}-night-row'); tab(g,'Today')
        card(g,'Temperature'); g.wait_for_selector('text=Skin through the day'); assert re.search(r'Skin, measured at \d\d:\d\d',g.inner_text('.page')) and '°C' in g.inner_text('.sheet'); assert g.locator('.col.range').count()==7
        g.click('text=Temperature by hour'); assert g.locator('tbody tr').count()>=8; back(g)
        card(g,'Steps'); x=g.locator('.bars.drag'); x.evaluate("n=>n.scrollIntoView({block:'center'})"); g.wait_for_timeout(900); was=x.inner_text(); o=x.bounding_box(); g.mouse.move(o['x']+o['width']*.42,o['y']+o['height']/2); g.mouse.down(); g.mouse.move(o['x']+o['width']*.45,o['y']+o['height']/2); got=x.inner_text(); g.mouse.up(); assert got!=was and '10:00' in got,(was,got)
        g.click('text=Steps by hour'); assert g.locator('tbody tr').count()>=5; back(g); g.click('[aria-label="Previous day"]')
        g.click('button.hi.pulse'); g.wait_for_selector('.close'); tab(g,'Ring'); g.wait_for_timeout(300); tab(g,'Today'); assert g.locator('.card').count()==5; g.click('[aria-label="Previous day"]')
        choose=lambda d: g.evaluate("d=>{const i=document.querySelector('.when input'),x=new Date();x.setDate(x.getDate()-d);i.value=dayId(x/1000);i.dispatchEvent(new Event('change'))}",d)
        choose(5); g.wait_for_selector('#when:has-text("Yesterday")',state='detached'); was=g.inner_text('#when'); tab(g,'Sleep'); assert was in g.inner_text('#when'),(was,g.inner_text('#when'))
        choose(200); until(g,"!document.querySelector('#when').textContent.includes(%r)"%was); tab(g,'Today'); assert g.inner_text('#when').startswith('Today,')
        choose(2); g.click('[aria-label="Back to today"]'); assert g.inner_text('#when').startswith('Today,')
        g.evaluate("HTMLInputElement.prototype.showPicker=function(){window.__asked=this.max}"); g.click('#when'); assert g.evaluate('__asked===dayId(Date.now()/1000)')
        tab(g,'Trends'); assert g.locator('.bar').count()==7; drawn(g,f'demo-{name}-week'); g.click('text=Month'); assert g.locator('.bar').count()==30; g.click('text=Year'); assert g.locator('.nights .day').count()==12
        g.click('text=Week'); t=g.inner_text('#range'); g.click('[aria-label="Previous period"]'); assert g.inner_text('#range')!=t and g.locator('.bar').count()==7; g.click('[aria-label="Next period"]'); assert g.inner_text('#range')==t and g.is_disabled('[aria-label="Next period"]')
        g.locator('.bar').nth(3).click(); g.wait_for_selector('text=Asleep about')
        tab(g,'Ring'); drawn(g,f'demo-{name}-ring'); assert re.search(r'about \d+ days left',g.inner_text('.battery')) and 'Uses in a day' in g.inner_text('main') and 'Last charged' in g.inner_text('main')
    if 'demo' in PART:
        tab(g,'Today'); g.click('text=Measure pulse'); until(g,"+document.querySelector('#live h1').textContent>40"); g.screenshot(path='shots/live.png'); g.click('text=Stop measuring'); g.wait_for_selector('#live',state='detached',timeout=20000)
        g.click('text=Measure pulse'); g.wait_for_selector('#live'); g.wait_for_timeout(300); g.go_back(); g.wait_for_selector('#live',state='detached',timeout=20000); assert g.url.endswith('#demo')
        # no bluetooth, like iPhone
        c=b.new_context(viewport={'width':390,'height':844}); g=c.new_page(); g.add_init_script("Object.defineProperty(Navigator.prototype,'bluetooth',{value:undefined})"); g.goto(U); g.wait_for_selector('text=No ring'); tab(g,'Ring'); g.wait_for_selector('text=This browser cannot use Bluetooth'); tab(g,'Today'); g.click('text=Open demo'); g.wait_for_selector('text=Synced.',timeout=30000); assert '#demo' in g.url
        g.click('#leave'); g.wait_for_selector('text=No ring'); assert '#demo' not in g.url
    if 'fit' in PART:
        g=page(360,720,url='about:blank')
        # all five cards are in sight on any usual phone or tablet, in every kind of day, and nothing to tap is small
        for w,h,sc in ((360,720,'steady'),(390,760,'steady'),(430,860,'steady'),(800,1232,'steady'),(1280,752,'steady'),(360,720,'sick'),(1280,752,'sick')):
            g.set_viewport_size({'width':w,'height':h}); g.goto('about:blank'); g.goto(U+'#demo='+sc); g.wait_for_selector('text=Synced.',timeout=30000); g.wait_for_timeout(1200)
            for _ in range(3):
                low=g.evaluate("[Math.max(...[...document.querySelectorAll('.card')].map(n=>n.getBoundingClientRect().bottom)),innerWidth>innerHeight?innerHeight:document.querySelector('nav').getBoundingClientRect().top]"); assert low[0]<=low[1] and fits(g),(w,h,low)
                assert g.evaluate("[...document.querySelectorAll('.pill,.arrow,#when,.card')].every(n=>n.getBoundingClientRect().height>=44)"); g.click('[aria-label="Previous day"]'); g.wait_for_timeout(700)
            if sc=='sick':
                g.click('[aria-label="Back to today"]'); g.click('button.hi.warm'); g.wait_for_selector('.close'); g.wait_for_timeout(700)
                assert g.evaluate("(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('.face h1'));const a=r.getBoundingClientRect(),b=document.querySelector('.close').getBoundingClientRect();return a.right<=b.left||a.bottom<=b.top})()"),(w,h); back(g); g.click('[aria-label="Previous day"]')
        g.goto('about:blank'); g.goto(U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000); g.click('[aria-label="Previous day"]')
        g.set_viewport_size({'width':390,'height':760}); g.wait_for_timeout(400); g.click('[aria-label="Back to today"]')
        # the ring can be synced from Today
        assert re.search(r'synced \d\d:\d\d',g.inner_text('.dates')); g.evaluate("S.cfg.last-=90000;render()"); assert re.search(r'synced \w{3} \d',g.inner_text('.dates')),g.inner_text('.dates')
        g.click('.pill'); g.wait_for_selector('.pill.busy'); assert g.is_disabled('.pill'); g.wait_for_selector('.pill:not(.busy)',timeout=30000); assert re.search(r'synced \d\d:\d\d',g.inner_text('.dates')); drawn(g,'demo-today-synced')
        # a swipe changes the day, but not on a chart, from the edge of the screen, or while scrolling
        c=g.context.new_cdp_session(g)
        def swipe(x,y,dx,dy=0):
            at=lambda k: [{'x':x+dx*k,'y':y+dy*k}]
            c.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':at(0)})
            for k in (.3,.6,1): c.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':at(k)})
            c.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]}); g.wait_for_timeout(700); return g.inner_text('#when')
        assert swipe(120,500,160).startswith('Yesterday') and g.locator('.wallet').count(); assert swipe(280,500,-160).startswith('Today') and swipe(280,500,-160).startswith('Today')
        assert swipe(8,500,160).startswith('Today') and swipe(120,300,60,160).startswith('Today'); g.evaluate('scrollTo(0,0)')
        card(g,'Pulse'); g.wait_for_timeout(600); g.locator('.line').first.evaluate("n=>n.scrollIntoView({block:'center'})"); o=g.locator('.line').first.bounding_box(); assert swipe(o['x']+60,o['y']+60,160).startswith('Today')
        # at rest the number stands close to its dot and never on the line
        for id in ('steady','first','sport'):
            g.goto('about:blank'); g.goto(U+'#demo='+id); g.wait_for_selector('text=Synced.',timeout=30000); card(g,'Pulse'); g.wait_for_timeout(1600)
            for far,hit in g.evaluate('''[...document.querySelectorAll('.line')].map(n=>{const t=n.querySelector('text').getBBox(),d=n.querySelector('circle'),x=+d.getAttribute('cx'),y=+d.getAttribute('cy'),p=n.querySelector('path'),L=p.getTotalLength(),X=Math.max(t.x-x,0,x-t.x-t.width),Y=Math.max(t.y-y,0,y-t.y-t.height);let hit=0;for(let i=0;i<=L;i+=2){const q=p.getPointAtLength(i);if(q.x>t.x&&q.x<t.x+t.width&&q.y>t.y+3&&q.y<t.y+t.height-4)hit++}return [Math.hypot(X,Y),hit]})'''): assert far<48 and hit==0,(id,far,hit)
    if 'scenes' in PART:
        g=page(390,844,url=U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000)
        # every scenario, picked from the list in Ring, on every screen
        big=lambda: g.inner_text('.battery b')
        for id,name,nights in (('short','Short nights',300),('sick','Sick days',300),('sport','Hard training',300),('gaps','Patchy data',100),('first','First day',0)):
            tab(g,'Ring'); g.click('text=Change demo data'); g.click(f'.scenes >> text={name}'); g.wait_for_selector(f'#demo >> text=Demo: {name}.'); g.wait_for_selector('text=Synced.',timeout=30000); assert g.url.endswith('#demo='+id)
            n=g.evaluate("DB.tx('nights','readonly',t=>t.objectStore('nights').getAll()).then(x=>x.length)"); assert n>=nights and (nights or not n),(name,n)
            for t in ('Today','Sleep','Trends','Ring'): tab(g,t); drawn(g,f'scene-{id}-{t.lower()}')
            tab(g,'Today'); g.locator('.signs').scroll_into_view_if_needed() if nights else None; got=g.inner_text('.signs .go') if nights else ''
            if id=='sick':
                assert got in ('Strong signs','Some signs') and 'of strain last night' in g.inner_text('main'),got; g.click('button.hi.warm'); g.wait_for_selector('.close'); assert g.inner_text('main h1')==got and g.locator('.val.odd').count()>=2; drawn(g,'signs-sick')
                g.click('.group >> text=Show >> nth=0'); g.wait_for_timeout(500); assert g.inner_text('main h1') in ('Strong signs','Some signs'); back(g)
            elif id=='short': assert got=='No signs'; g.click('.signs'); g.wait_for_selector('.close'); assert not g.locator('.val.odd').count(); drawn(g,'signs-none'); back(g)
            elif not nights: assert not g.locator('.signs').count()
            if id=='sick':
                # marking an illness, moving its start, ending it, starting over and undoing it; all of it is kept
                kept=lambda: g.evaluate("DB.get('usual').then(x=>JSON.stringify([x.sick.map(s=>[s.from,s.to]),x.from]))"); D=lambda n: g.evaluate("n=>shift(today(),n)",n); dumps=lambda x: __import__('json').dumps(x,separators=(',',':'))
                def hit(t,want): g.click(f'.item:has-text("{t}")'); g.wait_for_timeout(500); assert kept()==dumps(want),(t,kept(),want)
                g.click('[aria-label="Back to today"]'); g.wait_for_timeout(500); g.click('.signs'); g.wait_for_selector('.close'); hit('I am sick',[[[D(0),None]],None]); assert 'You are marked as sick' in g.inner_text('.claim'); g.click('[aria-label="Previous day"]'); g.wait_for_timeout(500); g.click('[aria-label="Previous day"]'); g.wait_for_timeout(500)
                hit('It started earlier',[[[D(-2),None]],None]); g.evaluate("S.day=null,render()"); g.wait_for_timeout(500); drawn(g,'signs-marked'); hit('I am well again',[[[D(-2),D(-1)]],None]); g.once('dialog',lambda d:d.accept()); hit('Start over',[[[D(-2),D(-1)]],D(0)]); assert g.inner_text('main h1')=='Learning'; drawn(g,'signs-over')
                hit('Started over',[[[D(-2),D(-1)]],None]); assert g.inner_text('main h1')==got; hit('Remove',[[],None]); hit('I am sick',[[[D(0),None]],None]); hit('I am well again',[[],None]); back(g)
            tab(g,'Ring'); assert big()==('9%' if id=='gaps' else '87%'); assert g.locator('[aria-current=true]').text_content().startswith(name)
        # the set-up walk-through
        g.click('text=Change demo data'); g.click('.scenes >> text=New ring'); g.wait_for_selector('#demo >> text=Demo: New ring.'); g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
        with g.expect_download() as d: g.click('text=Save key file')
        assert d.value.suggested_filename.startswith('demo-'); g.click('text=Install key and sync'); g.wait_for_selector('text=Synced.',timeout=30000); tab(g,'Sleep'); g.wait_for_selector('text=In bed,')
        assert g.evaluate("indexedDB.databases().then(d=>d.map(x=>x.name).sort().join())") in ('ring,ring-demo','ring-demo')
    if 'ring' in PART:
        # full real-bluetooth path with a fake adapter, first pairing attempt fails like Android does
        g=page(800,1280,mock=True); g.click('text=Set up ring'); g.screenshot(path='shots/setup.png'); g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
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
        tab(g,'Ring'); assert g.locator('[role=switch]:checked').count()==4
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
        # the demo opens from Ring, cannot change the real data, and leaves the way it came
        real="Promise.all(['meta','events','anchors','nights'].map(s=>DB.tx(s,'readonly',t=>t.objectStore(s).getAll()))).then(x=>JSON.stringify([x[0].filter(m=>!m?.[0]?.zone),...x.slice(1)]))"; was=g.evaluate(real); assert len(was)>10000
        tab(g,'Ring'); g.click('text=Open demo'); g.wait_for_selector('#demo >> text=Steady sleeper'); g.wait_for_selector('text=Synced.',timeout=60000)
        g.once('dialog',lambda d:d.accept()); tab(g,'Ring'); g.click('text=Delete everything'); g.wait_for_timeout(500)
        g.click('#leave'); g.wait_for_selector('#demo',state='hidden'); tab(g,'Sleep'); g.wait_for_selector('text=In bed,'); assert g.inner_text('.page')==night; assert g.evaluate(real)==was,'the demo changed real data'
        # the exported file rebuilds the same nights in an empty browser, twice without doubling anything
        f=page(800,1280); f.wait_for_selector('text=No ring'); tab(f,'Ring')
        for _ in range(2):
            with f.expect_file_chooser() as c: f.click('button:has-text("Import data")')
            c.value.set_files(csv); f.wait_for_selector('text=records imported',timeout=30000); tab(f,'Sleep'); f.wait_for_selector('text=In bed,'); got=f.inner_text('.page'); assert got==night,(got,night)
            tab(f,'Ring'); f.wait_for_selector('text=Connect ring')
            f.evaluate("say('')")
        with f.expect_file_chooser() as c: f.click('button:has-text("Import data")')
        c.value.set_files('README.md'); f.wait_for_selector('#msg:has-text("not a file exported by this app")')
        # a ring that was worn by day only
        e=page(390,844); e.wait_for_selector('text=No ring'); e.evaluate("""async()=>{const s=new SimRing({history:true}); await adopt({pid:1,key:'00'.repeat(16)}); const ev=s.events.filter(e=>[0x80,0x50].includes(e.tag));
          await DB.tx(['events','anchors'],'readwrite',t=>{for(const e of ev)t.objectStore('events').put({pid:1,ds:e.ds,tag:e.tag,h:hex(e.b)});t.objectStore('anchors').put({pid:1,ds:0,unix:s.t0})}); await DB.set('analysis',0)}""")
        e.reload(); e.wait_for_selector('text=Wear the ring to bed'); e.wait_for_selector('text=Last pulse'); drawn(e,'first-day'); assert e.evaluate("DB.get('days').then(d=>Object.keys(d).length)")>2
        e.click('[aria-label="Previous day"]'); e.wait_for_selector('text=No sleep was stored for this day.'); drawn(e,'first-yesterday'); card(e,'Pulse'); e.wait_for_selector('text=Typical pulse'); e.wait_for_selector('.line'); back(e); e.click('[aria-label="Back to today"]')
        for t in ('Sleep','Trends'): tab(e,t); drawn(e,f'first-{t}')
        # network is blocked by the page itself
        r=g.evaluate("fetch('https://example.com').then(()=>'LEAK',e=>'blocked')"); assert r=='blocked'
    if 'travel' in PART:
        # nights keep the clock of the place where they were slept, whatever the device's time zone is now
        g=page(390,844,mock=True,zone=None); g.click('text=Set up ring'); g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
        with g.expect_download(): g.click('text=Save key file')
        g.click('text=Install key and sync'); g.wait_for_selector('text=Synced.',timeout=60000)
        # the list of zones to choose from is hidden behind the chosen one, so it is left out
        page_text=lambda g: re.sub(r'(tap to change\n[^\n]+)\n.*?\n\n',r'\1\n\n',g.inner_text('.page'),flags=re.S)
        # the latest pulse is only minutes old, which no real flight is, so its time is left out too
        def screens(g):
            out=[]; tab(g,'Sleep'); g.wait_for_selector('text=In bed,')
            for _ in range(3): out.append(page_text(g)); g.click('[aria-label="Previous night"]'); g.wait_for_timeout(300)
            tab(g,'Today'); g.wait_for_selector('.wallet'); out.append(re.sub(r'(last, at |synced )[\d:]+',r'\1',g.inner_text('main'))); card(g,'Pulse'); out.append(re.sub(r'(Latest pulse\nat )[\d:]+',r'\1',g.inner_text('.page'))); back(g); tab(g,'Trends'); out.append(g.inner_text('main')); tab(g,'Sleep'); g.evaluate("pick(null)"); return out
        bare=lambda x: [t.replace(', Bratislava time','').replace(', UTC+1 time','').replace('UTC+1','Bratislava') for t in x]
        home=screens(g); assert 'Bratislava' in home[0] and 'Bratislava time' not in home[0],home[0]
        g.fly('Europe/Sofia')
        g.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); g.wait_for_selector('text=Bratislava time');
        there=screens(g); assert 'Bratislava time' in there[0] and bare(there)==home,(there,home); drawn(g,'travel-sleep')
        g.reload(); assert screens(g)==there
        # data from before zones were stored: the ring's own clock record still knows
        g.evaluate("DB.tx('meta','readwrite',t=>{t.objectStore('meta').delete('zones');t.objectStore('meta').put(2,'analysis')})"); g.reload(); got=screens(g); assert 'UTC+1 time' in got[0] and bare(got)==home,(got,home)
        # and if the ring kept none, the night can be put right by hand, and the ones before it follow
        g.evaluate("""(async()=>{const a=(await DB.all('events',S.pids[0])).filter(e=>e.tag===0x42);await DB.tx(['events','meta'],'readwrite',t=>{for(const e of a){t.objectStore('events').delete([e.pid,e.ds,e.tag,e.h]);t.objectStore('events').put({...e,h:e.h.slice(0,-2)+'00'})}t.objectStore('meta').delete('zones');t.objectStore('meta').put(2,'analysis')})})()""")
        g.reload(); got=screens(g); assert 'Sofia' in got[0] and got[0]!=home[0]; drawn(g,'travel-wrong')
        g.locator('.zone select').focus(); assert g.locator('.zone option').count()>300; g.locator('.zone select').select_option('Europe/Bratislava'); g.wait_for_selector('text=This night is shown in Bratislava time.'); assert screens(g)==there; drawn(g,'travel-fixed'); g.locator('.zone').scroll_into_view_if_needed(); drawn(g,'travel-zone')
        g.reload(); assert screens(g)==there; tab(g,'Ring')
        with g.expect_download() as d: g.click('text=Export data')
        f=page(390,844,zone='Asia/Tokyo'); f.wait_for_selector('text=No ring'); tab(f,'Ring')
        with f.expect_file_chooser() as c: f.click('button:has-text("Import data")')
        c.value.set_files(d.value.path()); f.wait_for_selector('text=records imported',timeout=30000); tab(f,'Sleep'); f.wait_for_selector('text=In bed,'); got=page_text(f); assert got.split('\n')[1:]==there[0].split('\n')[1:],(got,there[0])  # it can be the next day there
    logs=lambda g: g.evaluate("lines.join('\\n')")
    if 'model' in PART:
        # the sleep model runs beside the page for a night with every heartbeat, the others keep the estimate, and both say so
        FULL='Stages are worked out from every heartbeat'; ROUGH='so these stages are a rough guess'
        def demo(js=''):
            g=page(390,844,url='about:blank'); g.add_init_script(js); g.goto(U+'#demo'); g.wait_for_selector('text=Synced.',timeout=60000); tab(g,'Sleep'); g.wait_for_selector('text=Sleep stages, estimate'); return g
        g=demo(); assert FULL in g.inner_text('.page') and ROUGH not in g.inner_text('.page'); assert 'sleep model: done×1' in logs(g) or 'done×1' in logs(g),logs(g); drawn(g,'model-sleep')
        g.click('[aria-label="Previous night"]'); g.wait_for_selector('text='+ROUGH); assert FULL not in g.inner_text('.page'); drawn(g,'model-rough')
        # the next sync does not work the same night out again
        tab(g,'Ring'); g.click('text=Sync now'); until(g,"/kept×1/.test(lines.join())",30)
        # an old browser, or a model that crashes, leaves the estimate and says why
        for js,why in (('delete window.Worker','Worker is not defined'),('delete window.DecompressionStream;window.Worker=class{postMessage(){setTimeout(()=>this.onerror({message:"broke"}))}terminate(){}}','broke')):
            g=demo(js); assert ROUGH in g.inner_text('.page') and 'failed×1' in logs(g) and why in logs(g),logs(g)
        # after an update the stored nights show at once, and the new stages follow
        g=page(390,844,mock=True); g.click('text=Set up ring'); g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
        with g.expect_download(): g.click('text=Save key file')
        g.click('text=Install key and sync'); g.wait_for_selector('text=Synced.',timeout=60000); tab(g,'Sleep'); g.wait_for_selector('text='+FULL); new=g.inner_text('.page')
        g.evaluate("DB.tx(['meta','nights'],'readwrite',t=>{const s=t.objectStore('nights');s.getAll().onsuccess=e=>{for(const n of e.target.result){delete n.spent;delete n.made;s.put(n)}};t.objectStore('meta').put(3,'analysis')})")
        g.add_init_script("window.Worker=class extends Worker{postMessage(x){setTimeout(()=>super.postMessage(x),1500)}}"); g.reload(); tab(g,'Sleep'); g.wait_for_selector('text='+ROUGH); assert g.evaluate('!!S.busy')
        g.wait_for_selector('text='+FULL,timeout=30000); assert g.inner_text('.page')==new and g.evaluate("DB.get('analysis')")==5 and not g.evaluate('S.busy')
    if 'walk' in PART:
        # the walking sensor: a ring may refuse it or not know it, and switching it off by hand lasts
        for no in ('unknown','refused',''):
            g=page(390,844,mock=True); g.click('text=Set up ring')
            g.evaluate("no=>{const s=__sim,was=s.write;s.write=function(w){const walk=w[0]===0x2f&&w[3]===11;if(walk&&no==='unknown')return;if(walk&&no&&w[2]===0x22)return this.say(0x2f,3,0x23,11,2);return was.call(this,w)}}",no)
            g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
            with g.expect_download(): g.click('text=Save key file')
            g.click('text=Install key and sync'); g.wait_for_selector('text=Synced.',timeout=60000); tab(g,'Ring')
            want={'unknown':(3,3),'refused':(4,3),'':(4,4)}[no]; assert (g.locator('[role=switch]').count(),g.locator('[role=switch]:checked').count())==want,(no,logs(g))
            assert ('the ring said no' in logs(g))==(want==(4,3)) and ('walking sensor: switched on' in logs(g))==(want==(4,4)),logs(g)
        g.locator('label:has-text("Walking") input').click(); until(g,'__sim.modes[11]===0&&!S.busy'); g.click('text=Sync now'); until(g,"lines.filter(l=>/sleep model/.test(l)).length===2&&!S.busy",30); assert g.evaluate('__sim.modes[11]')==0 and g.locator('[role=switch]:checked').count()==3
    if 'moves' in PART:
        # movement: the graphics chip is played by the processor here
        b.close(); b=p.chromium.launch(args=['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'])
        ALLOW="{const g=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(k,o){if(window.__none&&k==='webgl2')return null;if(o)delete o.failIfMajorPerformanceCaveat;return g.call(this,k,o)}}"
        def demo(calm=False,none=False):
            c=b.new_context(viewport={'width':390,'height':844},has_touch=True,timezone_id=zone,reduced_motion='reduce' if calm else 'no-preference'); g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e)))
            g.add_init_script(('window.__none=true;' if none else '')+ALLOW); g.goto(U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000); return g
        flows="document.querySelectorAll('.flow').length"; ran="document.getAnimations().filter(a=>a.playState==='running'&&a.timeline===document.timeline).length"
        pixels="(()=>{const c=document.querySelector('.flow'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let s=0,h=0;for(let i=0;i<d.length;i+=4){s+=d[i];h=(h*31+d[i])|0}return [s/d.length*4,h]})()"
        g=demo(); until(g,flows+'===5'); a=g.evaluate(pixels); g.wait_for_timeout(900); z=g.evaluate(pixels); assert a[0]>5 and a[1]!=z[1],'the metal does not move'
        # words and digits end as plain text, whatever was moving, and nothing keeps running
        for t in ('Sleep','Trends','Ring','Today'):
            tab(g,t); until(g,"!document.querySelector('.dg,.w')&&!%s"%ran,8); assert g.locator('nav [aria-current]').inner_text().strip()==t and g.locator('nav i').count()==1
        n=g.inner_text('main h1'); g.click('[aria-label="Previous day"]'); g.click('[aria-label="Next day"]'); until(g,"!document.querySelector('.dg,.w')",8); assert g.inner_text('main h1')==n
        # a tap far too fast for the movement still lands on the right page
        for t in ('Sleep','Ring','Trends','Today','Sleep'): tab(g,t)
        g.wait_for_selector('text=Sleep stages, estimate'); until(g,flows+'>0')
        # with reduced motion, or without a graphics chip, the still pictures stay and everything works
        g=demo(calm=True); assert g.evaluate(flows)==0; tab(g,'Sleep'); assert g.evaluate(ran)==0 and not g.locator('.dg,.w').count(); drawn(g,'calm-sleep')
        g=demo(none=True); tab(g,'Sleep'); drawn(g,'still-sleep'); assert g.evaluate(flows)==0
        # a device that stays too slow ends with the still pictures by itself
        g=demo(); until(g,flows+'>0'); g.evaluate("(()=>{const f=()=>{const t=performance.now();while(performance.now()-t<45);if(Flow.on){Flow.stir();requestAnimationFrame(f)}};f()})()"); until(g,"!Flow.on",40); assert g.evaluate(flows)==0; tab(g,'Sleep'); drawn(g,'slow-sleep')
    print('page errors:',errs); b.close(); assert not [x for x in errs if 'example.com' not in x]
