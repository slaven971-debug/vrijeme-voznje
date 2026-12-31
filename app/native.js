/* Vrijeme vožnje – Android sloj (Capacitor).
   Ista web aplikacija (index.html) radi u APK-u; ovaj fajl samo zamjenjuje ono što Android WebView nema:
   - GPS: navigator.geolocation ide preko pozadinske usluge s trajnom obaviješću (radi i kad je ekran zaključan)
   - dijeljenje fajlova (navigator.share), spremanje fajlova (VVNative.download)
   - obavještenja (Notification), glas (speechSynthesis), glasovne komande (SpeechRecognition)
   - postavke telefona za rad u pozadini (Xiaomi: autostart, baterija) i provjera nove verzije APK-a */
(function(){
'use strict';
const C=window.Capacitor;
if(!C||!C.isNativePlatform||!C.isNativePlatform())return;
const reg=n=>C.registerPlugin(n);
const BG=reg('BackgroundGeolocation'),LN=reg('LocalNotifications'),FS=reg('Filesystem'),SH=reg('Share'),
      TTS=reg('TextToSpeech'),SRP=reg('SpeechRecognition'),SYS=reg('VVSystem'),APP=reg('App');
const log=(...a)=>{try{console.log('[VV]',...a);}catch(e){}};
const REPO='slaven971-debug/vrijeme-voznje';
const BUILD=String(window.VV_BUILD||'dev');

/* ---------- obavještenja ---------- */
let notifPerm='default';
const CH='upozorenja';
async function notifInit(){
  try{
    let p=await LN.checkPermissions();
    if(p.display!=='granted')p=await LN.requestPermissions();
    notifPerm=p.display==='granted'?'granted':(p.display==='denied'?'denied':'default');
    await LN.createChannel({id:CH,name:'Upozorenja',description:'Vožnja, pauza, granica',importance:5,visibility:1,vibration:true,lights:true});
  }catch(e){log('notif',e&&e.message);}
  return notifPerm;
}
let notifId=1000,notifLast='';
class VVNotification{
  constructor(title,opt){
    opt=opt||{};
    LN.schedule({notifications:[{id:(notifId++)%100000+1000,title:String(title||'Vrijeme vožnje'),body:String(opt.body||''),channelId:CH,smallIcon:'ic_stat_vv',isExactNotification:false}]}).then(()=>{notifLast='ok';}).catch(e=>{notifLast=String(e&&e.message||e);log('notify',notifLast);});
  }
  static get permission(){return notifPerm;}
  static requestPermission(){return notifInit();}
}
try{Object.defineProperty(window,'Notification',{value:VVNotification,configurable:true,writable:true});}catch(e){window.Notification=VVNotification;}

/* ---------- GPS u pozadini (zamjena za navigator.geolocation) ---------- */
let gpsSeq=0,lastPos=null,bgState='nije pokrenut';
const fixes=[],stats={n:0,hidden:0,maxLag:0}; // zadnjih 1200 tačaka (20 min) i brojač, za provjeru
const watches={};
function toPos(l){
  return {coords:{latitude:l.latitude,longitude:l.longitude,accuracy:l.accuracy==null?999:l.accuracy,altitude:l.altitude,
    altitudeAccuracy:l.altitudeAccuracy,heading:l.bearing,speed:l.speed==null?null:l.speed},timestamp:l.time||Date.now()};
}
async function bgStart(id){
  const w=watches[id];if(!w)return;
  await notifInit(); // Android 13+: bez ove dozvole se trajna obavijest ne vidi
  try{
    const cid=await BG.addWatcher({
      backgroundTitle:'Vrijeme vožnje radi',
      backgroundMessage:'Prati vožnju, odmor, km i granice i kad je ekran zaključan.',
      requestPermissions:true,stale:false,distanceFilter:0
    },(loc,err)=>{
      if(err){
        bgState='greška: '+(err.message||err.code);log('gps err',err.code,err.message);
        if(w.err)w.err({code:err.code==='NOT_AUTHORIZED'?1:2,message:err.message||''});
        return;
      }
      if(!loc)return;
      bgState='radi';lastPos=toPos(loc);
      fixes.push({t:Date.now(),lt:loc.time,lat:+loc.latitude.toFixed(5),lon:+loc.longitude.toFixed(5),acc:loc.accuracy,spd:loc.speed,vis:document.visibilityState});if(fixes.length>1200)fixes.shift();
      stats.n++;if(document.hidden)stats.hidden++;if(loc.time)stats.maxLag=Math.max(stats.maxLag,Date.now()-loc.time);
      w.ok(lastPos);
    });
    if(!watches[id]){BG.removeWatcher({id:cid}).catch(()=>{});return;}
    w.cid=cid;bgState='radi';
  }catch(e){
    const m=String(e&&e.message||e);log('addWatcher',m);
    if(/Service not running/i.test(m)&&(w.tries=(w.tries||0)+1)<20){setTimeout(()=>bgStart(id),500);return;}
    bgState='greška: '+m;
    if(w.err)w.err({code:/denied|NOT_AUTHORIZED|permission/i.test(m)?1:2,message:m});
  }
}
const geo={
  watchPosition(ok,err){const id=++gpsSeq;watches[id]={ok,err};bgStart(id);return id;},
  clearWatch(id){const w=watches[id];delete watches[id];if(w&&w.cid)BG.removeWatcher({id:w.cid}).catch(()=>{});},
  getCurrentPosition(ok,err){
    if(lastPos&&Date.now()-lastPos.timestamp<60e3){setTimeout(()=>ok(lastPos),0);return;}
    const id=geo.watchPosition(p=>{geo.clearWatch(id);ok(p);},e=>{geo.clearWatch(id);if(err)err(e);});
  }
};
try{Object.defineProperty(navigator,'geolocation',{value:geo,configurable:true});}catch(e){log('geo override',e);}

/* ---------- fajlovi: spremanje i dijeljenje ---------- */
function b64(blob){return new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]||'');r.onerror=()=>no(r.error);r.readAsDataURL(blob);});}
const safe=n=>String(n||'fajl').replace(/[\\/:*?"<>|]+/g,'_');
async function toCache(file,name){
  const r=await FS.writeFile({path:'dijeljenje/'+safe(name||file.name),data:await b64(file),directory:'CACHE',recursive:true});
  return r.uri;
}
// navigator.share s fajlovima: Androidov meni „Podijeli“ (Gmail, Viber, WhatsApp, Drive…). Odustajanje = greška, kao u Chromeu.
navigator.canShare=d=>!!d&&!!((d.files&&d.files.length)||d.text||d.url);
navigator.share=async d=>{
  d=d||{};const files=[];
  for(const f of d.files||[])files.push(await toCache(f,f.name));
  try{await SH.share({title:d.title||'',text:d.text||undefined,url:d.url||undefined,files:files.length?files:undefined,dialogTitle:d.title||'Podijeli'});}
  catch(e){const err=new Error(String(e&&e.message||'Odustano'));err.name='AbortError';throw err;}
};
// „Preuzmi“: spremi u Dokumenti/Vrijeme voznje i otvori meni Podijeli (pregled, slanje, Drive)
async function download(blob,name){
  name=safe(name);let saved=false;
  try{await FS.writeFile({path:'Vrijeme voznje/'+name,data:await b64(blob),directory:'DOCUMENTS',recursive:true});saved=true;}catch(e){log('documents',e&&e.message);}
  try{const uri=await toCache(blob,name);await SH.share({title:name,files:[uri],dialogTitle:saved?'Spremljeno u Dokumenti/Vrijeme voznje – podijeli':'Podijeli '+name});}
  catch(e){log('share',e&&e.message);}
  return saved;
}

/* ---------- glas (speechSynthesis) ---------- */
let ttsLang='hr-HR';
(async()=>{try{const l=(await TTS.getSupportedLanguages()).languages||[];
  ttsLang=l.find(x=>/^hr/i.test(x))||l.find(x=>/^bs/i.test(x))||l.find(x=>/^sr.*Latn/i.test(x))||l.find(x=>/^sr/i.test(x))||'hr-HR';}catch(e){}})();
class Utt{constructor(t){this.text=String(t||'');this.lang='';this.rate=1;this.voice=null;}}
const synth={
  onvoiceschanged:null,speaking:false,pending:false,paused:false,
  getVoices(){return [];},
  speak(u){synth.speaking=true;TTS.speak({text:u.text,lang:ttsLang,rate:u.rate||1,pitch:1,volume:1,category:'playback',queueStrategy:1})
    .catch(e=>log('tts',e&&e.message)).finally(()=>{synth.speaking=false;});},
  cancel(){TTS.stop().catch(()=>{});synth.speaking=false;},pause(){},resume(){}
};
try{Object.defineProperty(window,'speechSynthesis',{value:synth,configurable:true,writable:true});}catch(e){}
window.SpeechSynthesisUtterance=Utt;

/* ---------- glasovne komande (SpeechRecognition) ---------- */
class Rec{
  constructor(){this.lang='hr-HR';this.interimResults=false;this.maxAlternatives=3;this.onresult=null;this.onerror=null;this.onend=null;}
  async start(){
    const end=()=>{try{this.onend&&this.onend();}catch(e){}};
    try{
      const a=await SRP.available();if(!a.available)throw Object.assign(new Error('nema'),{code:'service-not-allowed'});
      let p=await SRP.checkPermissions();if(p.speechRecognition!=='granted')p=await SRP.requestPermissions();
      if(p.speechRecognition!=='granted')throw Object.assign(new Error('dozvola'),{code:'not-allowed'});
      const r=await SRP.start({language:this.lang,maxResults:this.maxAlternatives||3,prompt:'Reci komandu',partialResults:false,popup:true});
      const m=(r&&r.matches)||[];
      if(m.length){const r0=m.map(t=>({transcript:String(t),confidence:1}));this.onresult&&this.onresult({results:[r0]});}
    }catch(e){try{this.onerror&&this.onerror({error:e.code||'no-speech'});}catch(_){}}
    end();
  }
  stop(){SRP.stop().catch(()=>{});}
  abort(){this.stop();}
}
window.SpeechRecognition=Rec;window.webkitSpeechRecognition=Rec;

/* ---------- Android postavke u aplikaciji ---------- */
async function sysInfo(){try{return await SYS.info();}catch(e){return {};}}
async function panel(){
  const h=[...document.querySelectorAll('h2')].find(x=>x.textContent.trim()==='Postavke');if(!h)return;
  const box=document.createElement('div');box.id='vvAndroid';box.className='set';
  box.innerHTML='<div style="padding:10px 12px"><div class="sub" id="vvAState" style="margin:0 0 8px;line-height:1.5"></div>'+
    '<div class="row-btns" style="flex-wrap:wrap">'+
    '<button class="btn" id="vvBat">Baterija: bez ograničenja</button>'+
    '<button class="btn" id="vvAuto">Autostart (Xiaomi)</button>'+
    '<button class="btn" id="vvSet">Dozvole aplikacije</button></div>'+
    '<div class="sub" style="margin-top:8px;line-height:1.5">Trajna obavijest „Vrijeme vožnje radi“ mora stajati gore. Ne zatvaraj aplikaciju prevlačenjem iz nedavnih; na Xiaomiju je u nedavnim zaključaj (katanac).</div></div>';
  const h2=document.createElement('h2');h2.textContent='Rad u pozadini (Android)';
  h.parentNode.insertBefore(h2,h);h.parentNode.insertBefore(box,h);
  const st=box.querySelector('#vvAState');
  async function refresh(){
    const i=await sysInfo();
    st.innerHTML='GPS u pozadini: <b>'+bgState+'</b><br>Obavještenja: <b>'+(notifPerm==='granted'?'dozvoljena':'nisu dozvoljena')+'</b><br>Štednja baterije: <b>'+
      (i.ignoringBattery?'isključena (dobro)':'uključena – dodirni „Baterija“')+'</b>'+(i.manufacturer?'<br>Telefon: '+i.manufacturer+' '+(i.model||'')+' · Android '+(i.release||''):'')+
      '<br>APK verzija: <b>'+BUILD+'</b>';
  }
  box.querySelector('#vvBat').onclick=()=>SYS.requestIgnoreBattery().catch(()=>SYS.openAppSettings());
  box.querySelector('#vvAuto').onclick=()=>SYS.openAutostart().catch(()=>SYS.openAppSettings());
  box.querySelector('#vvSet').onclick=()=>SYS.openAppSettings().catch(()=>BG.openSettings());
  refresh();setInterval(refresh,15e3);
  APP.addListener('resume',refresh).catch(()=>{});
}

/* ---------- nova verzija APK-a (GitHub Releases) ---------- */
async function provjeriApk(){
  if(!navigator.onLine||!/^\d+$/.test(BUILD))return;
  try{
    const r=await fetch('https://api.github.com/repos/'+REPO+'/releases/latest',{headers:{Accept:'application/vnd.github+json'},cache:'no-store'});
    if(!r.ok)return;const j=await r.json();const m=String(j.tag_name||'').match(/(\d+)$/);
    if(!m||+m[1]<=+BUILD)return;
    const a=(j.assets||[]).find(x=>/\.apk$/i.test(x.name));if(!a)return;
    let b=document.getElementById('vvUpd');
    if(!b){b=document.createElement('a');b.id='vvUpd';b.target='_blank';b.rel='noopener';
      b.style.cssText='display:block;position:sticky;top:0;z-index:50;background:#F5B800;color:#111;font-weight:600;padding:10px 14px;text-align:center;text-decoration:none';
      document.body.insertBefore(b,document.body.firstChild);}
    b.href=a.browser_download_url;b.textContent='Nova verzija aplikacije ('+m[1]+') – dodirni za preuzimanje i instaliraj preko postojeće';
  }catch(e){}
}

window.VVNative={notifLast:()=>notifLast+' perm='+notifPerm,fixes,stats,download,notifInit,bgState:()=>bgState,lastPos:()=>lastPos,build:BUILD};
document.addEventListener('DOMContentLoaded',()=>{panel();setTimeout(provjeriApk,8000);setInterval(provjeriApk,6*3600e3);});
log('native ready, build',BUILD);
})();
