'use strict';
const $=id=>document.getElementById(id);
const owner=location.pathname==='/owner';
$('owner').hidden=!owner;$('receiver').hidden=owner;
if(owner){$('nav').href='/';$('nav').textContent='受け取りページ';}
let issued='',busy=false,cancelled=false,activeXHR=null;
const MAX_FILE=5000000000, MAX_SINGLE=100000000;
const fmt=n=>n>=1e9?(n/1e9).toFixed(2)+' GB':n<1e6?(n/1000).toFixed(1)+' KB':(n/1e6).toFixed(1)+' MB';
const date=t=>new Date(t).toLocaleString('ja-JP');
const msg=(id,s)=>{$(id).textContent=s;};
function deliveryState(state){$('delivery').dataset.state=state;}
function deliveryProgress(value){
  const n=Math.max(0,Math.min(100,Number(value)||0));
  $('progress').value=n;
  $('delivery').style.setProperty('--delivery-position',n+'%');
  msg('progress-percent',Math.floor(n)+'%');
}
function startDelivery(){deliveryState('waiting');deliveryProgress(0);$('delivery').hidden=false;}
function sendingProgress(value){deliveryProgress(value);deliveryState(value>=100?'waiting':'walking');}

async function request(path,body={}){
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',credentials:'same-origin'});
  let data;try{data=await r.json();}catch{throw Error('通信に失敗しました。');}
  if(!r.ok){const e=Error(data.error||'処理に失敗しました。');e.status=r.status;throw e;}return data;
}
$('code').addEventListener('input',()=>{$('result').hidden=true;$('download-code').value='';});
$('lookup').addEventListener('submit',async e=>{
  e.preventDefault();$('result').hidden=true;msg('receive-message','確認中…');
  const code=$('code').value,button=e.target.querySelector('button');button.disabled=true;
  try{const d=await request('/api/lookup',{code});msg('receive-message','');msg('file-name',d.name);msg('file-info',fmt(d.size)+' · 期限 '+date(d.expires));msg('mode-note',d.mode==='secure'?'このファイルはダウンロード開始後、再取得できません。通信状態を確認してから開始してください。':'有効期限内は何度でもダウンロードできます。');$('download-code').value=code;$('result').hidden=false;}catch(e){msg('receive-message',e.message);}finally{button.disabled=false;}
});
$('download-form').addEventListener('submit',()=>{if($('mode-note').textContent.includes('再取得')){setTimeout(()=>{$('result').hidden=true;msg('receive-message','ダウンロードを要求しました。取得状況はブラウザでご確認ください。');},100);}});
function drawList(files){
  const root=$('files');root.replaceChildren();
  if(!files.length){const p=document.createElement('p');p.textContent='ファイルはありません。';root.append(p);return;}
  for(const f of files){const entry=document.createElement('div');entry.className='entry';const d=document.createElement('div'),name=document.createElement('strong'),detail=document.createElement('small');name.textContent=f.name;const states={active:'受取可能',pending:'アップロード中',consumed:'受取済み',revoked:'無効化済み'};detail.textContent=fmt(f.size)+' · '+(f.state==='active'&&f.expires<=Date.now()?'期限切れ':states[f.state]||f.state)+(f.expires?' · '+date(f.expires):'');d.append(name,detail);entry.append(d);
    if(['active','pending'].includes(f.state)){const b=document.createElement('button');b.className='secondary small';b.textContent='無効化';b.onclick=async()=>{if(!confirm('このコードを無効化しますか？'))return;b.disabled=true;try{await request('/api/owner/revoke',{id:f.id});await refresh();}catch(e){msg('list-message',e.message);b.disabled=false;}};entry.append(b);}root.append(entry);
  }
}
function showControls(files){drawList(files);$('login-panel').hidden=true;$('controls').hidden=false;msg('login-message','');}
function showLogin(){$('delivery').hidden=true;deliveryState('waiting');issued='';$('issued-code').textContent='';$('issued').hidden=true;$('controls').hidden=true;$('login-panel').hidden=false;$('files').replaceChildren();$('upload').reset();msg('upload-message','');msg('list-message','');}
async function refresh(){try{const d=await request('/api/owner/list');showControls(d.files);msg('list-message','');}catch(e){if(e.status===401&&!busy){showLogin();msg('login-message','ログインしてください。');}else msg('list-message',e.message);}}
$('login').addEventListener('submit',async e=>{e.preventDefault();const button=e.target.querySelector('button');button.disabled=true;const password=$('token').value;$('token').value='';try{await request('/api/owner/login',{password});const d=await request('/api/owner/list');showControls(d.files);}catch(e){msg('login-message',e.message);}finally{button.disabled=false;}});
$('logout').onclick=async()=>{if(busy)return;const b=$('logout');b.disabled=true;try{await request('/api/owner/logout');showLogin();}catch(e){msg('list-message',e.message);}finally{b.disabled=false;}};
$('refresh').onclick=refresh;
function uploadBytes(path,bytes,extra,onProgress){
  return new Promise((resolve,reject)=>{
    if(cancelled){reject(Error('中断しました。'));return;}
    const x=new XMLHttpRequest();activeXHR=x;
    x.open('POST',path);
    x.setRequestHeader('Content-Type','application/octet-stream');
    for(const [k,v] of Object.entries(extra))x.setRequestHeader(k,String(v));
    x.upload.onprogress=ev=>{if(ev.lengthComputable)onProgress(ev.loaded);};
    x.onload=()=>{let d;try{d=JSON.parse(x.responseText);}catch{}
      if(x.status>=200&&x.status<300&&d){resolve(d);return;}
      const e=Error(d?.error||'アップロードに失敗しました。');e.status=x.status;reject(e);
    };
    x.onerror=()=>{const e=Error('通信に失敗しました。');e.status=0;reject(e);};
    x.onabort=()=>reject(Error('中断しました。'));
    x.onloadend=()=>{if(activeXHR===x)activeXHR=null;};
    x.send(bytes);
  });
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function retryPart(fn){
  for(let attempt=0;;attempt++){
    if(cancelled)throw Error('中断しました。');
    try{return await fn();}catch(e){
      if(cancelled||attempt>=3||!(e.status===0||e.status===409||e.status===429||e.status>=500))throw e;
      deliveryState('waiting');msg('upload-message','通信を再試行中… ('+(attempt+1)+'/3)');
      await wait(1000*2**attempt);
    }
  }
}
$('cancel-upload').onclick=()=>{cancelled=true;deliveryState('stopped');activeXHR?.abort();$('cancel-upload').disabled=true;msg('upload-message','中断処理中…');};
$('file').addEventListener('change',()=>{if(!busy){$('delivery').hidden=true;deliveryState('waiting');}});
$('upload').addEventListener('submit',async e=>{
  e.preventDefault();if(busy)return;
  const f=$('file').files[0];if(!f||f.size<1||f.size>MAX_FILE){msg('upload-message','1バイト〜5GBのファイルを選んでください。');return;}
  const mode=new FormData(e.target).get('mode'),ttl=Number($('ttl').value);
  busy=true;cancelled=false;issued='';$('issued').hidden=true;$('issued-code').textContent='';$('upload-button').disabled=true;$('cancel-upload').hidden=false;$('cancel-upload').disabled=false;startDelivery();msg('upload-message','アップロード中…');
  let id=null,finished=false;
  try{
    let d;
    if(f.size<=MAX_SINGLE){
      // A single POST still uses the original API for small files.
      $('cancel-upload').hidden=true;
      d=await uploadBytes('/api/owner/upload',f,{'X-File-Name':encodeURIComponent(f.name),'X-Drop-Mode':mode,'X-TTL-Hours':ttl},n=>{sendingProgress(n/f.size*100);if(n>=f.size)msg('upload-message','保存処理中…');});
    }else{
      const session=await request('/api/owner/multipart/start',{name:f.name,size:f.size,mode,ttl});
      id=session.id;
      if(session.partSize!==50000000||session.partCount!==Math.ceil(f.size/session.partSize)||!id)throw Error('アップロード設定が不正です。');
      for(let n=1;n<=session.partCount;n++){
        const offset=(n-1)*session.partSize,chunk=f.slice(offset,Math.min(offset+session.partSize,f.size));
        if(cancelled)throw Error('中断しました。');
        msg('upload-message','アップロード中… '+n+' / '+session.partCount);
        await retryPart(()=>uploadBytes('/api/owner/multipart/part',chunk,{'X-Upload-Id':id,'X-Part-Number':n},loaded=>{sendingProgress((offset+loaded)/f.size*100);}));
        deliveryProgress((offset+chunk.size)/f.size*100);deliveryState('waiting');
      }
      if(cancelled)throw Error('中断しました。');
      $('cancel-upload').disabled=true;deliveryState('waiting');msg('upload-message','ファイルを結合中…');
      // Retry only an explicit 503. If the final response is lost, revoke rather than expose a lost code.
      for(let attempt=0;;attempt++){
        try{d=await request('/api/owner/multipart/complete',{id});break;}
        catch(err){if(err.status!==503||attempt>=2)throw err;await wait(1000*2**attempt);}
      }
    }
    if(!d?.code)throw Error('コードの発行に失敗しました。');
    finished=true;deliveryProgress(100);deliveryState('success');issued=d.code;msg('issued-code',issued.match(/.{4}/g).join(' '));$('issued').hidden=false;msg('upload-message','発行しました。');$('file').value='';
  }catch(err){
    deliveryState('stopped');
    let revoked=true;
    if(id&&!finished){try{await request('/api/owner/revoke',{id});}catch{revoked=false;}}
    msg('upload-message',err.message+(revoked?'':' 管理画面で無効化してください。'));
  }finally{
    busy=false;activeXHR=null;$('upload-button').disabled=false;$('cancel-upload').hidden=true;refresh();
  }
});
$('copy').onclick=async()=>{if(!issued)return;try{await navigator.clipboard.writeText(issued);msg('upload-message','コピーしました。');}catch{msg('upload-message','コピーできませんでした。コードを手動で共有してください。');}};

if(owner){const b=$('login').querySelector('button');b.disabled=true;request('/api/owner/list').then(d=>showControls(d.files)).catch(e=>{if(e.status!==401)msg('login-message',e.message);}).finally(()=>{b.disabled=false;});}
