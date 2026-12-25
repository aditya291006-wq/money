const V='money-v34';
const FILES=['./','index.html','manifest.webmanifest','icons/icon-180.png','icons/icon-192.png','icons/icon-512.png','lib/fraunces.woff2','lib/fraunces-rupee.woff2','lib/inter.woff2','lib/inter-ext.woff2','lib/padaku.js','lib/pdf.min.js','lib/pdf.worker.min.js','lib/xlsx.full.min.js','reminder.ics'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const u=new URL(e.request.url);if(u.origin!==location.origin)return;
const page=e.request.mode==='navigate'||u.pathname.endsWith('/index.html')||u.pathname.endsWith('/');
if(page){e.respondWith(fetch(e.request,{cache:'no-store'}).then(r=>{const c=r.clone();caches.open(V).then(x=>x.put('index.html',c));return r}).catch(()=>caches.match('index.html')));return}
e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(r=>r||fetch(e.request)))});

// ---- notifications: the server writes the words, this only shows them ----
self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch(x){}
e.waitUntil(self.registration.showNotification(d.title||'Money tracker',{body:d.body||'',tag:d.tag,icon:'icons/icon-192.png',data:{go:d.go,pass:d.pass},actions:d.pass?[{action:'personal',title:'Personal'},{action:'household',title:'Household'}]:[]}))});
self.addEventListener('notificationclick',e=>{const d=e.notification.data||{},go=/^(home|mail|week|insights)$/.test(d.go)?d.go:'home';e.notification.close();
const openApp=async()=>{const w=(await clients.matchAll({type:'window',includeUncontrolled:true}))[0];if(w){try{await w.focus();w.postMessage({go});return}catch(x){}}await clients.openWindow('./?go='+go)};
// Personal or Household was tapped on the notification itself (Android): save it without opening the app
const sort=async()=>{try{const r=await fetch('https://jccxvetqdjdkjgyqtert.supabase.co/functions/v1/bank-mail',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'sort',pass:d.pass,to:e.action})});if((await r.json()).ok)return}catch(x){}await openApp()};
e.waitUntil(e.action&&d.pass?sort():openApp())});
