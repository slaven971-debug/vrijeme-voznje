// Test APK-a na emulatoru: lažni GPS, aplikacija u pozadini i zaključan ekran.
// Scenarij: kod kuće (baza) -> HOME + zaključavanje -> vožnja 3,6 km -> stajanje 6 min -> povratak kući -> stajanje kod kuće.
// Na kraju se iz aplikacije (WebView, DevTools) pročitaju zapisi i provjeri da su vremena i km tačni.
import {execSync} from 'node:child_process';
import {writeFileSync, mkdirSync} from 'node:fs';

const PKG = 'ba.vrijemevoznje.app';
const OUT = process.env.OUT || 'emu-out';
mkdirSync(OUT, {recursive: true});
const sh = (c, o = {}) => execSync(c, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...o}).trim();
const adb = c => sh('adb ' + c);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const shot = name => {try{execSync(`adb exec-out screencap -p > ${OUT}/${name}.png`);}catch(e){log('screencap fail', name);}};

// generička tačka (nije stvarna adresa korisnika)
const HOME = {lat: 44.77220, lon: 17.19100};
const STEP = 0.00018; // ~20 m po sekundi na sjever = 72 km/h
let cur = {...HOME};
// geo fix <lon> <lat> <visina> <sateliti> <brzina u čvorovima>; 20 m/s = 38,9 čv
const fix = (p, kn = 0) => adb(`emu geo fix ${p.lon.toFixed(6)} ${p.lat.toFixed(6)} 150 8 ${kn}`);

async function hold(sec, p) {for (let i = 0; i < sec; i++) {fix(p); await sleep(1000);}}
async function drive(sec, dir) {for (let i = 0; i < sec; i++) {cur = {lat: cur.lat + dir * STEP, lon: cur.lon}; fix(cur, 38.9); await sleep(1000);}}

// ---------- DevTools (CDP) ----------
let ws, seq = 0; const pend = {};
async function cdpConnect() {
  for (let i = 0; i < 60; i++) {
    try {
      const sock = sh(`adb shell cat /proc/net/unix | grep -o 'webview_devtools_remote_[0-9]*' | head -1`);
      if (sock) {
        sh(`adb forward tcp:9222 localabstract:${sock}`);
        const list = await (await fetch('http://127.0.0.1:9222/json')).json();
        const page = list.find(t => t.type === 'page' && /localhost/.test(t.url));
        if (page) {
          ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((ok, no) => {ws.onopen = ok; ws.onerror = no;});
          ws.onmessage = m => {const d = JSON.parse(m.data); if (d.id && pend[d.id]) {pend[d.id](d); delete pend[d.id];}};
          return;
        }
      }
    } catch (e) {}
    await sleep(2000);
  }
  throw new Error('DevTools WebView nije dostupan');
}
function cdp(method, params = {}) {const id = ++seq; ws.send(JSON.stringify({id, method, params})); return new Promise(r => pend[id] = r);}
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', {expression: expr, returnByValue: true, awaitPromise: true});
  if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result && r.result.result ? r.result.result.value : undefined;
}

const results = [];
const check = (name, ok, info) => {results.push({name, ok: !!ok, info}); log(ok ? 'PASS' : 'FAIL', name, info || '');};

(async () => {
  const t = {};
  adb(`shell pm grant ${PKG} android.permission.ACCESS_FINE_LOCATION`);
  adb(`shell pm grant ${PKG} android.permission.ACCESS_COARSE_LOCATION`);
  try {adb(`shell pm grant ${PKG} android.permission.POST_NOTIFICATIONS`);} catch (e) {}
  adb('shell settings put secure location_mode 3');
  await hold(5, HOME);
  adb(`shell am start -n ${PKG}/.MainActivity`);
  await sleep(8000);
  await cdpConnect();
  log('CDP connected, build', await ev('window.VVNative&&VVNative.build'));

  // početno stanje: baza = kuća, brojilo 100000 km
  await ev(`localStorage.setItem('vrijeme-voznje-v1', JSON.stringify({entries:[],profile:{name:'Test',plate:'TEST1'},
    pn:{cfg:{baza:{lat:${HOME.lat},lon:${HOME.lon}},r:300,sljedeci:7},nalozi:[],odo:{km:100000,at:0}},odo:0,
    opts:{auto:true,voice:true,wake:false},updatedAt:Date.now()})); localStorage.removeItem('vrijeme-voznje-lastfix'); localStorage.removeItem('vrijeme-voznje-alive'); true`);
  await cdp('Page.reload');
  ws.close(); await sleep(6000); await cdpConnect();
  await hold(30, HOME);
  const s0 = await ev(`({bg:VVNative.bgState(),stats:VVNative.stats,last:VVNative.fixes.slice(-3),hasNative:!!window.VVNative})`);
  log('start', JSON.stringify(s0));
  check('GPS iz pozadinske usluge stiže u aplikaciju', s0.stats && s0.stats.n > 5, JSON.stringify(s0.stats));
  shot('01-aplikacija');
  const notif = sh(`adb shell dumpsys notification --noredact | grep -A3 "pkg=${PKG}" | head -40 || true`);
  writeFileSync(`${OUT}/notifications-start.txt`, notif);
  const svc = sh(`adb shell dumpsys activity services ${PKG} || true`);
  writeFileSync(`${OUT}/services-start.txt`, svc);
  check('Pozadinska usluga s trajnom obavijesti radi', /isForeground=true/.test(svc) && /Vrijeme vožnje radi|ba\.vrijemevoznje\.app/.test(notif), '');
  adb('shell cmd statusbar expand-notifications'); await sleep(1500); shot('02-obavijest'); adb('shell cmd statusbar collapse');

  // aplikacija u pozadinu + ekran zaključan
  adb('shell input keyevent KEYCODE_HOME'); await sleep(1000);
  adb('shell input keyevent KEYCODE_SLEEP'); await sleep(2000);
  log('screen', sh(`adb shell dumpsys power | grep -m1 -o "mWakefulness=[A-Za-z]*"`));
  ws.close();

  t.drive1 = Date.now(); log('vožnja 1 (zaključano)');
  await drive(180, +1);
  t.stop1 = Date.now(); log('stajanje 6 min (zaključano)');
  await hold(360, cur);
  t.drive2 = Date.now(); log('vožnja nazad (zaključano)');
  await drive(180, -1);
  cur = {...HOME};
  t.home = Date.now(); log('kod kuće (zaključano)');
  await hold(150, HOME);
  t.end = Date.now();

  // otključaj i pročitaj
  adb('shell input keyevent KEYCODE_WAKEUP'); await sleep(1000);
  adb('shell wm dismiss-keyguard'); await sleep(1000);
  adb(`shell am start -n ${PKG}/.MainActivity`); await sleep(4000);
  await cdpConnect();
  // stanje upisano DOK je bio zaključan (localStorage), prije nego što ga otključavanje išta promijeni
  const st = await ev(`JSON.parse(localStorage.getItem('vrijeme-voznje-v1'))`);
  const stats = await ev('VVNative.stats');
  writeFileSync(`${OUT}/state.json`, JSON.stringify({t, stats, state: st}, null, 1));
  // sve GPS tačke: da se vidi šta je emulator stvarno poslao ako vožnja nije upisana
  writeFileSync(`${OUT}/tacke.json`, JSON.stringify(await ev('VVNative.fixes')));
  shot('03-poslije');
  const E = (st.entries || []).sort((a, b) => a.start - b.start);
  const fmt = x => new Date(x).toISOString().slice(11, 19);
  log('zapisi:', E.map(e => e.type + '@' + fmt(e.start)).join(', '));
  log('faze:', Object.entries(t).map(([k, v]) => k + '@' + fmt(v)).join(', '));
  log('stats', JSON.stringify(stats));
  const near = (a, b, tol) => a != null && Math.abs(a - b) <= tol;
  check('Tačke GPS-a obrađene i dok je ekran zaključan', stats.hidden > 600, 'skriveno obrađeno: ' + stats.hidden + ', max kašnjenje ' + stats.maxLag + ' ms');
  const d1 = E.find(e => e.type === 'drive' && e.start >= t.drive1 - 60e3);
  check('Vožnja upisana od polaska (zaključan)', d1 && near(d1.start, t.drive1, 90e3), d1 ? 'vožnja od ' + fmt(d1.start) + ', polazak ' + fmt(t.drive1) : 'nema vožnje');
  const r1 = E.find(e => e.type === 'rest' && e.start >= t.stop1 - 60e3 && e.start < t.drive2);
  check('Pauza upisana od stajanja (zaključan)', r1 && near(r1.start, t.stop1, 90e3), r1 ? 'pauza od ' + fmt(r1.start) + ', stao ' + fmt(t.stop1) : 'nema pauze');
  const d2 = E.find(e => e.type === 'drive' && e.start >= t.drive2 - 60e3 && e.start < t.home);
  check('Ponovni polazak upisan (zaključan)', d2 && near(d2.start, t.drive2, 90e3), d2 ? 'vožnja od ' + fmt(d2.start) : 'nema');
  const r2 = E.find(e => e.type === 'rest' && e.start >= t.home - 60e3);
  check('Kod kuće: Odmor odmah od stajanja', r2 && near(r2.start, t.home, 90e3) && r2.start - t.home < 90e3, r2 ? 'odmor od ' + fmt(r2.start) + ', stigao ' + fmt(t.home) : 'nema odmora kod kuće');
  const km = (st.odo || 0) / 1000;
  check('Km po GPS-u (stvarno ~7,2 km)', km > 6.0 && km < 8.5, km.toFixed(2) + ' km');
  const n = (st.pn && st.pn.nalozi) || [];
  check('Putni nalog otvoren pri polasku', n.length >= 1 && near(n[0].otvoren, t.drive1, 120e3), JSON.stringify(n.map(x => ({broj: x.broj, vrsta: x.vrsta, otvoren: fmt(x.otvoren), km0: x.km0, zatvoren: x.zatvoren && fmt(x.zatvoren)}))));
  // obavještenje (upozorenje) dok je aplikacija u pozadini
  adb('shell input keyevent KEYCODE_HOME'); await sleep(1500);
  await ev(`new Notification('Vrijeme vožnje',{body:'Test upozorenja 30 min'}); true`); await sleep(2500);
  const nn = sh(`adb shell dumpsys notification --noredact | grep -c "Test upozorenja 30 min" || true`);
  adb('shell cmd statusbar expand-notifications'); await sleep(1500); shot('04-upozorenje'); adb('shell cmd statusbar collapse');
  check('Upozorenje se pokaže kao Android obavijest', +nn > 0, 'pronađeno ' + nn + ', ' + await ev('VVNative.notifLast()'));
  adb(`shell am start -n ${PKG}/.MainActivity`); await sleep(3000);

  // uvoz kopije: starija kopija iz web verzije mora zamijeniti podatke u aplikaciji
  const backup = {entries: [{id: 'imp1', type: 'rest', start: Date.now() - 3 * 86400e3}, {id: 'imp2', type: 'drive', start: Date.now() - 2 * 86400e3}],
    profile: {name: 'Kopija', plate: 'KOP1'}, pn: {cfg: {sljedeci: 40}, nalozi: [{id: 'n1', broj: 35, godina: 2026, vrsta: 'T', otvoren: Date.now() - 5 * 86400e3, zatvoren: Date.now() - 4 * 86400e3, km0: 1000, km1: 2000}]}, updatedAt: Date.now() - 86400e3};
  const imp = await ev(`(async()=>{window.confirm=()=>true;const f=new File([${JSON.stringify(JSON.stringify(backup))}],'kopija.json',{type:'application/json'});
    const dt=new DataTransfer();dt.items.add(f);const i=document.getElementById('impIn');i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(r=>setTimeout(r,1500));const s=JSON.parse(localStorage.getItem('vrijeme-voznje-v1'));
    return {msg:document.getElementById('setMsg').textContent,ids:s.entries.map(e=>e.id),plate:s.profile.plate,nalozi:(s.pn&&s.pn.nalozi||[]).map(n=>n.broj)};})()`);
  check('Uvoz kopije zamjenjuje podatke', imp && imp.plate === 'KOP1' && imp.ids.includes('imp1') && imp.ids.includes('imp2') && imp.nalozi.includes(35), JSON.stringify(imp));
  await ev(`document.getElementById('setMsg').scrollIntoView({block:'center'}); true`); await sleep(800); shot('05-uvoz');
  await ev(`document.getElementById('vvAndroid').scrollIntoView({block:'center'}); true`); await sleep(800); shot('06-android-postavke');
  await ev(`window.scrollTo(0,0); true`); await sleep(800); shot('07-vrh');

  writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 1));
  const failed = results.filter(r => !r.ok).length;
  log(failed ? failed + ' provjera nije prošlo' : 'sve provjere prošle');
  process.exit(failed ? 1 : 0);
})().catch(e => {console.error(e); process.exit(2);});
