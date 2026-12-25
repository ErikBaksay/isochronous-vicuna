"""Runs the built index.html in Chrome with a fake Bluetooth ring. Needs: pip install playwright, and Chrome."""
import http.server,os,threading
os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
from playwright.sync_api import sync_playwright
os.makedirs('shots',exist_ok=True)
class Q(http.server.SimpleHTTPRequestHandler):
    def __init__(s,*a,**k): super().__init__(*a,directory='.',**k)
    def log_message(s,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',8123),Q); threading.Thread(target=srv.serve_forever,daemon=True).start()
U='http://localhost:8123/index.html'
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
    g=page(1280,800,url=U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000); g.screenshot(path='shots/demo-tablet.png',full_page=True)
    g=page(390,844,dark=True,url=U+'#demo'); g.wait_for_selector('text=Synced.',timeout=30000); g.screenshot(path='shots/demo-phone.png',full_page=True)
    assert g.evaluate('document.documentElement.scrollWidth<=innerWidth')
    g.click('text=Measure heart rate now'); g.wait_for_selector('text=bpm, live',timeout=15000); g.click('text=Stop measuring'); g.wait_for_selector('text=Measure heart rate now',timeout=20000)
    # full real-bluetooth path with a fake adapter, first pairing attempt fails like Android does
    g=page(800,1280,mock=True); g.screenshot(path='shots/setup.png'); g.click('text=Connect ring'); g.wait_for_selector('text=Connected. Save',timeout=30000)
    assert g.is_disabled('text=Install key and sync')
    with g.expect_download() as d: g.click('text=Save key file')
    key=open(d.value.path()).read().strip(); assert len(key)==32
    g.screenshot(path='shots/setup2.png'); g.click('text=Install key and sync'); g.wait_for_selector('text=Synced.',timeout=60000)
    assert g.evaluate("__sim.constructor && Array.from(__sim.key,x=>x.toString(16).padStart(2,'0')).join('')")==key
    print('modes',g.evaluate('__sim.modes'), 'filters',g.evaluate('JSON.stringify(__opts)'))
    sent=g.evaluate('__sim.sent'); print(len(sent),'requests; first ops',sorted({s[:2] for s in sent})); assert not any(s[:2] in('1a','2b','03') for s in sent)
    lg=g.evaluate("document.querySelector('#log').textContent"); assert key not in lg and 'DEMO0000' not in lg; print(lg)
    with g.expect_download() as d: g.click('text=Export all data')
    print(open(d.value.path()).read()[:160]); g.wait_for_selector('text=records exported')
    g.evaluate('__dev.gatt.disconnect()'); g.wait_for_selector('text=Connect and sync'); g.click('text=Connect and sync'); g.wait_for_selector('text=Synced.',timeout=30000); print(g.inner_text('#msg'))
    g.screenshot(path='shots/after.png',full_page=True)
    # network is blocked by the page itself
    r=g.evaluate("fetch('https://example.com').then(()=>'LEAK',e=>'blocked')"); assert r=='blocked'
    # no bluetooth, like iPhone
    c=b.new_context(viewport={'width':390,'height':844}); g=c.new_page(); g.add_init_script("Object.defineProperty(Navigator.prototype,'bluetooth',{value:undefined})"); g.goto(U); g.wait_for_selector('text=This browser cannot use Bluetooth'); g.click('button:has-text("Look around")'); g.wait_for_selector('text=Synced.',timeout=30000)
    print('page errors:',[e for e in errs]); b.close()
