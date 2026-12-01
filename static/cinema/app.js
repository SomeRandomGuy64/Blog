/* Fazon Nexus · Cinema Planner — boot: fetch the listings from the API, show loading / error states, then
   start the Listings (listings.js) and Schedule (planner.js) tabs. The feedback section (feedback.js) talks to <API>/../feedback
   and starts straight away, independent of the listings.
   API URL: the wrapper's data-api (front-matter param `api`). For local testing, ?api=<url> overrides it, but only for
   http://localhost or http://127.0.0.1 URLs. The visitor's saved regions (regions.js) are sent as ?regions=a,b; a 400
   for them (a region the server no longer knows) drops the saved choice and loads the default regions once.
   A download that breaks off part-way (common on mobile data with many regions) is retried once, then reported as
   interrupted rather than as bad data. */
(function(){
const root=document.getElementById('cinema-app');if(!root)return;
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function apiURL(){let u=root.dataset.api||'';if(window.fazonHost)u=window.fazonHost(u);
  try{const o=new URLSearchParams(location.search).get('api');
    if(o){const x=new URL(o,location.href);
      if(x.protocol==='http:'&&(x.hostname==='localhost'||x.hostname==='127.0.0.1'))u=x.href;
      else console.warn('Cinema Planner: ignoring ?api= (only http://localhost or http://127.0.0.1 URLs are allowed)')}}catch(e){}
  return u}
const API=apiURL(),st=$('cstatus'),body=$('cbody'),RG=CINEMA_REGIONS();
try{if(API)CINEMA_FEEDBACK(new URL('feedback',API).href)}catch(e){console.error(e)}
let loading=false;
function showError(title,detail,retry){const rk=retry&&RG.load().length;
  st.innerHTML=`<div class="cerr" role="alert"><b>${esc(title)}</b><span class="meta">${esc(detail)}</span>`+
    (retry?'<button type="button" id="cretry">Try again</button>':'')+
    (rk?'<button type="button" class="alt" id="crdef">Load the default regions instead</button>':'')+'</div>';
  st.hidden=false;const b=$('cretry');if(b){b.onclick=load;b.focus({preventScroll:true})}
  const d=$('crdef');if(d)d.onclick=()=>{RG.save([]);load()}}
function valid(D){return D&&typeof D==='object'&&Array.isArray(D.cinemas)&&Array.isArray(D.shows)&&D.films&&typeof D.films==='object'&&
  typeof D.from==='string'&&typeof D.to==='string'}
async function get(u){const ac=typeof AbortController!=='undefined'?new AbortController():null,tm=ac&&setTimeout(()=>ac.abort(),30000);
  try{return await fetch(u,{headers:{Accept:'application/json'},signal:ac?ac.signal:undefined})}
  catch(err){throw new Error(err&&err.name==='AbortError'?'the server took too long to answer':'couldn’t reach the listings server (offline, or it’s down)')}
  finally{tm&&clearTimeout(tm)}}
// The body is read separately from the JSON parse: fetch() resolves once the headers arrive, so a connection that drops
// part-way (common on mobile data with a big selection) rejects in r.text(). That's an interrupted download, not bad data.
class Interrupted extends Error{}
async function readJSON(r){let t;try{t=await r.text()}catch(err){throw new Interrupted('the download was interrupted before it finished (this usually means a weak or patchy connection)')}
  try{return JSON.parse(t)}catch(err){throw new Error('the listings server sent something that isn’t valid listings data')}}
const wait=ms=>new Promise(f=>setTimeout(f,ms));
async function load(){if(loading)return;loading=true;
  st.innerHTML='<div class="cload" role="status"><span class="spin" aria-hidden="true"></span>Loading listings…</div>';st.hidden=false;
  let D,keys=RG.load(),note='';
  try{if(!API)throw new Error('no API address configured');
    for(let n=0;;n++){
      try{let r=await get(RG.url(API,keys));
        if(r.status===400&&keys.length){RG.save([]);keys=[];note='Your saved regions aren’t available any more, so the default regions are shown.';
          console.warn('Cinema Planner: the server rejected the saved regions; loading the default regions');r=await get(RG.url(API,[]))}
        if(!r.ok)throw new Error(`the listings server answered HTTP ${r.status}`);
        D=await readJSON(r);break}
      catch(err){if(!(err instanceof Interrupted)||n>=1)throw err;   // one automatic retry, for an interrupted download only
        console.warn('Cinema Planner: listings download interrupted; retrying once');
        st.innerHTML='<div class="cload" role="status"><span class="spin" aria-hidden="true"></span>The download was interrupted. Trying again…</div>';
        await wait(1500)}}
    if(!valid(D))throw new Error('the listings data is incomplete');
  }catch(err){loading=false;let m=String(err&&err.message||err)+'.';
    if(err instanceof Interrupted&&keys.length>1)m+=` You’re loading ${keys.length} regions, which is a big download. Fewer regions load much faster.`;
    showError('Couldn’t load the cinema listings.',m,true);return}
  loading=false;
  try{st.hidden=true;st.innerHTML='';body.hidden=false;
    D.same=CINEMA_SAME({api:API,url:()=>RG.url(API,keys)});D.same.start(D,root);
    const L=CINEMA_LISTINGS(D);CINEMA_PLANNER(D,L)}
  catch(err){console.error(err);body.hidden=true;
    showError('Something went wrong displaying the listings.',String(err&&err.message||err),false);return}
  try{RG.picker(D,note)}catch(err){console.error(err)}}
load();
})();
