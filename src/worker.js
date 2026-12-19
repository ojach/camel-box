export const MAX_FILE = 5_000_000_000;
export const MAX_SINGLE = 100_000_000;
export const PART_SIZE = 50_000_000;
const MAX_TOTAL = 10_000_000_000;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MODES = ['secure','easy'];
const TTLS = [1,6,24,72,168];
const MAX_ROWS = 100;
const HOUR = 3600000;
const SESSION_AGE = 24*HOUR;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{12}$/;
const SECRET_RE = /^[a-f0-9]{64}$/;
const enc = new TextEncoder();
export const headers = {
  'Cache-Control': 'no-store, private, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' https://ojapp.app; manifest-src 'self' data:; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'"
};
const json = (data, status=200, extra={}) => new Response(JSON.stringify(data), {status, headers:{...headers,'Content-Type':'application/json; charset=utf-8',...extra}});
const fail = (status,error) => json({error},status);
const unavailable = () => fail(404,'コードが無効、期限切れ、または受取済みです。');
export function generateCode() {
  return [...crypto.getRandomValues(new Uint8Array(12))].map(b=>ALPHABET[b & 31]).join('');
}
export function normalizeCode(value) {
  const c = String(value ?? '').trim().toUpperCase().replace(/[ -]/g,'');
  return CODE_RE.test(c) ? c : null;
}
export function safeName(name) {
  return String(name ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\/\\]/gu,'_').slice(0,180).trim() || 'download';
}
export function disposition(name) {
  return "attachment; filename=\"download\"; filename*=UTF-8''"+encodeURIComponent(safeName(name).toWellFormed()).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
}
async function hmac(secret, message) {
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(message)))].map(b=>b.toString(16).padStart(2,'0')).join('');
}
export function equalToken(a,b) {
  if (!SECRET_RE.test(a) || !SECRET_RE.test(b)) return false;
  let d=0; for(let i=0;i<64;i++) d |= a.charCodeAt(i)^b.charCodeAt(i); return d===0;
}
function validPassword(value){
  if(typeof value!=='string'||value.length>256||!value.isWellFormed()||value!==value.trim()||/[\p{Cc}\p{Cf}]/u.test(value))return false;
  const length=[...value].length;
  return length>=15&&length<=128;
}
async function equalPassword(value,expected){
  if(!validPassword(value))return false;
  const [a,b]=await Promise.all([value,expected].map(v=>crypto.subtle.digest('SHA-256',enc.encode(v))));
  if(typeof crypto.subtle.timingSafeEqual==='function')return crypto.subtle.timingSafeEqual(a,b);
  // Portable implementation for the Node test environment.
  const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;
  for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
  return diff===0;
}
function ready(env) {
  return validPassword(env.OWNER_TOKEN) &&
    (env.CODE_SECRET===undefined||(SECRET_RE.test(env.CODE_SECRET)&&env.OWNER_TOKEN!==env.CODE_SECRET));
}
function randomSecret(){return [...crypto.getRandomValues(new Uint8Array(32))].map(b=>b.toString(16).padStart(2,'0')).join('');}

function registry(env){return env.REGISTRY.get(env.REGISTRY.idFromName('main-v1'));}
async function call(env, action, body={}) {
  return registry(env).fetch('https://internal/'+action,{method:'POST',body:JSON.stringify(body)});
}
async function keyCall(env, action){
  const keyStore=env.REGISTRY.get(env.REGISTRY.idFromName('keys-v1'));
  const r=await keyStore.fetch('https://internal/'+action,{method:'POST',body:'{}'});
  if(!r.ok)throw Error('key storage');
  const data=await r.json();
  if(data.key!==null&&!SECRET_RE.test(data.key??''))throw Error('key storage');
  return data.key;
}
async function codeKey(env){
  if(env.CODE_SECRET!==undefined)return env.CODE_SECRET; // Preserve legacy codes and rate keys.
  let key=await keyCall(env,'key-read');
  if(key)return key;
  // Never silently replace a missing legacy key while existing drops still depend on it.
  const check=await call(env,'auto-key-allowed');
  if(!check.ok){
    key=await keyCall(env,'key-read'); // Another concurrent first request may have initialized it.
    if(key)return key;
    return null;
  }
  return keyCall(env,'key-init');
}
async function ownerSessionKey(env,codeSecret){
  // Keep existing legacy sessions valid; for new passwords, derive with a separate random key
  // so a stolen session digest and cookie cannot be used to verify password guesses alone.
  if(env.CODE_SECRET!==undefined&&SECRET_RE.test(env.OWNER_TOKEN))return env.OWNER_TOKEN;
  return hmac(codeSecret,'owner-session-v2:'+env.OWNER_TOKEN);
}
async function small(req,max=1024) {
  const length=req.headers.get('Content-Length');
  if(length!==null && (!/^\d+$/.test(length)||Number(length)>max)) throw Error('body');
  const reader=req.body?.getReader(); if(!reader) throw Error('body');
  let size=0, chunks=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('body');}chunks.push(value);}}
  finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}
  return new TextDecoder().decode(bytes);
}
function secureOrigin(req,url) {
  return req.headers.get('Origin')===url.origin && (!req.headers.has('Sec-Fetch-Site')||req.headers.get('Sec-Fetch-Site')==='same-origin');
}
async function clientKey(req,codeSecret) {
  return hmac(codeSecret,'ip:'+ (req.headers.get('CF-Connecting-IP')||'unknown'));
}
function cookieName(url){return url.protocol==='https:'?'__Host-camel-session':'camel-local-session';}
function sessionCookie(url,value,age){return cookieName(url)+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(url.protocol==='https:'?'; Secure':'');}
async function sessionDigest(req,url,sessionKey){
  const name=cookieName(url)+'=';
  const values=(req.headers.get('Cookie')||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(name));
  if(values.length!==1)return null;
  const value=values[0].slice(name.length);
  return SECRET_RE.test(value)?hmac(sessionKey,'session:'+value):null;
}
function publicMeta(row) {return {name:row.name,size:row.size,mode:row.mode,expires:row.expires};}
export default {
  async fetch(req,env,ctx) {
    try {
      const url=new URL(req.url), path=url.pathname;
      if(url.protocol!=='https:' && !['localhost','127.0.0.1'].includes(url.hostname)) return fail(403,'HTTPSが必要です。');
      if(req.method==='GET' && ['/','/owner','/app.js','/style.css','/icon.svg','/camel-box.webp'].includes(path)){
        const asset=await env.ASSETS.fetch(new Request(new URL(path==='/'||path==='/owner'?'/index.html':path,url),req));
        const h=new Headers(asset.headers);for(const [k,v] of Object.entries(headers))h.set(k,v);
        return new Response(asset.body,{status:asset.status,headers:h});
      }
      if(!path.startsWith('/api/')) return fail(404,'Not found');
      if(req.method!=='POST') return fail(405,'Method not allowed');
      if(!secureOrigin(req,url)) return fail(403,'Forbidden');
      if(!ready(env)) return fail(503,'所有者による初期設定が必要です。管理者パスワード（15〜128文字）と既存のSecret設定を確認してください。');
      if(!path.startsWith('/api/owner/')&&!['/api/lookup','/api/download'].includes(path))return fail(404,'Not found');
      const codeSecret=await codeKey(env);
      if(!codeSecret||codeSecret===env.OWNER_TOKEN)return fail(503,'既存のCODE_SECRET設定を確認してください。');
      if(path.startsWith('/api/owner/')) {
        const sessionKey=await ownerSessionKey(env,codeSecret);
        const auth=req.headers.get('Authorization')||'';
        let token=auth.startsWith('Bearer ')?auth.slice(7):'';
        if(path==='/api/owner/login'&&!auth){
          try{token=JSON.parse(await small(req,2048))?.password;}catch{token='';}
        }
        const bearer=await equalPassword(token,env.OWNER_TOKEN);
        if(path==='/api/owner/logout'){
          const digest=await sessionDigest(req,url,sessionKey);
          if(digest){const r=await call(env,'session-delete',{digest});if(!r.ok)return r;}
          return json({ok:true},200,{'Set-Cookie':sessionCookie(url,'',0)});
        }
        const digest=(!auth&&path!=='/api/owner/login')?await sessionDigest(req,url,sessionKey):null;
        const authenticated=bearer||(digest&&(await call(env,'session-check',{digest})).ok);
        if(!authenticated) {
          const r=await call(env,'rate',{kind:'owner',ip:await clientKey(req,codeSecret)});
          return r.ok?fail(401,'認証できません。'):r;
        }
        if(path==='/api/owner/login'){
          const value=randomSecret();
          const old=await sessionDigest(req,url,sessionKey);
          const r=await call(env,'session-create',{digest:await hmac(sessionKey,'session:'+value),old});
          if(!r.ok)return r;
          return json({ok:true},200,{'Set-Cookie':sessionCookie(url,value,SESSION_AGE/1000)});
        }
        if(path==='/api/owner/list')return call(env,'list');
        if(path==='/api/owner/revoke'){
          const data=JSON.parse(await small(req));
          if(!UUID_RE.test(data.id??''))return fail(400,'Invalid ID');
          return call(env,'revoke',{id:data.id});
        }
        // Only the authenticated owner can start, upload, finish or cancel a multipart transfer.
        if(path==='/api/owner/multipart/start'){
          let data;try{data=JSON.parse(await small(req,2048));}catch{return fail(400,'入力が不正です。');}
          const {size,mode,ttl}=data??{};
          if(!Number.isSafeInteger(size)||size<=MAX_SINGLE||size>MAX_FILE)return fail(413,'ファイルは100MB超〜5GBです。');
          if(!MODES.includes(mode)||!TTLS.includes(ttl)||typeof data.name!=='string')return fail(400,'設定が不正です。');
          const id=crypto.randomUUID(),name=safeName(data.name);
          // Reservation digest is unrelated to any usable receiving code.
          const digest=await hmac(codeSecret,'pending:'+id);
          const r=await call(env,'mp-start',{id,digest,name,size,mode,ttl});
          if(!r.ok)return r;
          return json({id,partSize:PART_SIZE,partCount:Math.ceil(size/PART_SIZE)},201);
        }
        if(path==='/api/owner/multipart/part'){
          const id=req.headers.get('X-Upload-Id')||'',number=Number(req.headers.get('X-Part-Number'));
          const length=req.headers.get('Content-Length')||'',size=Number(length);
          if(!UUID_RE.test(id)||!Number.isSafeInteger(number)||number<1||number>Math.ceil(MAX_FILE/PART_SIZE))return fail(400,'パート情報が不正です。');
          if(!/^\d+$/.test(length)||!Number.isSafeInteger(size)||size<1||size>PART_SIZE||!req.body)return fail(413,'パートサイズが不正です。');
          if(req.headers.get('Content-Encoding')&&req.headers.get('Content-Encoding')!=='identity')return fail(415,'圧縮リクエストは利用できません。');
          const locked=await call(env,'mp-lock',{id,number,size});
          if(!locked.ok)return locked;
          const lock=await locked.json();
          if(lock.done)return json({ok:true});
          try{
            const upload=env.FILES.resumeMultipartUpload('files/'+id,lock.uploadId);
            const part=await upload.uploadPart(number,req.body);
            const done=await call(env,'mp-record',{id,number,lock:lock.lock,etag:part.etag});
            if(!done.ok){try{await call(env,'mp-unlock',{id,lock:lock.lock});}catch{}return done;}
            return json({ok:true});
          }catch{
            try{await call(env,'mp-unlock',{id,lock:lock.lock});}catch{}
            return fail(503,'パート送信に失敗しました。');
          }
        }
        if(path==='/api/owner/multipart/complete'){
          let data;try{data=JSON.parse(await small(req));}catch{return fail(400,'入力が不正です。');}
          const id=data?.id;
          if(!UUID_RE.test(id??''))return fail(400,'Invalid ID');
          const code=generateCode(),digest=await hmac(codeSecret,'code:'+code);
          const r=await call(env,'mp-complete',{id,digest});
          if(!r.ok)return r;
          return json({code,id,...await r.json()},201);
        }
        if(path==='/api/owner/upload'){
          const raw=req.headers.get('Content-Length');
          if(!raw || !/^\d+$/.test(raw))return fail(411,'ファイルサイズが必要です。');
          const size=Number(raw);
          if(!Number.isSafeInteger(size)||size<1||size>MAX_SINGLE||!req.body)return fail(413,'ファイルは1バイト〜100MBです。');
          if(req.headers.get('Content-Encoding') && req.headers.get('Content-Encoding')!=='identity')return fail(415,'圧縮リクエストは利用できません。');
          let name;try{name=safeName(decodeURIComponent(req.headers.get('X-File-Name')||''));}catch{return fail(400,'ファイル名が不正です。');}
          const mode=req.headers.get('X-Drop-Mode'), ttl=Number(req.headers.get('X-TTL-Hours'));
          if(!['secure','easy'].includes(mode)||![1,6,24,72,168].includes(ttl))return fail(400,'設定が不正です。');
          const code=generateCode(), digest=await hmac(codeSecret,'code:'+code), id=crypto.randomUUID();
          const prepared=await call(env,'prepare',{id,digest,name,size,mode,ttl});
          if(!prepared.ok)return prepared;
          try {
            const result=await env.FILES.put('files/'+id,req.body,{httpMetadata:{contentType:'application/octet-stream'}});
            if(!result||result.size!==size)throw Error('size');
            const done=await call(env,'activate',{id});
            if(!done.ok)throw Error('activation');
            return json({code,id,name,size,mode,expires:(await done.json()).expires},201);
          }catch{
            // A failed or interrupted upload stays inaccessible and is collected by cleanup.
            try{await call(env,'revoke',{id});}catch{}
            return fail(500,'アップロードを完了できませんでした。');
          }
        }
        return fail(404,'Not found');
      }
      if(!['/api/lookup','/api/download'].includes(path))return fail(404,'Not found');
      const rate=await call(env,'rate',{kind:'public',ip:await clientKey(req,codeSecret)});
      if(!rate.ok)return rate;
      if(path==='/api/download'&&req.headers.has('Range'))return fail(416,'分割ダウンロードはできません。');
      let value;
      try { const body=await small(req);value=path==='/api/lookup'?JSON.parse(body).code:new URLSearchParams(body).get('code'); }catch{return fail(400,'入力が不正です。');}
      const code=normalizeCode(value);if(!code)return unavailable();
      const digest=await hmac(codeSecret,'code:'+code);
      const r=await call(env,path==='/api/lookup'?'lookup':'claim',{digest});
      if(!r.ok)return r;
      const row=await r.json();
      if(path==='/api/lookup')return json(publicMeta(row));
      const obj=await env.FILES.get('files/'+row.id);
      if(!obj)return unavailable();
      // Secure mode is consumed atomically BEFORE streaming. No retry/resume.
      return new Response(obj.body,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Disposition':disposition(row.name),'Content-Length':String(obj.size),'Accept-Ranges':'none'}});
    }catch{return fail(500,'処理に失敗しました。');}
  },
  async scheduled(event,env,ctx){ctx.waitUntil((async()=>{const r=await call(env,'cleanup');if(!r.ok)throw Error('Cleanup failed');})());}
};

export class Registry {
  constructor(ctx,env){
    this.ctx=ctx;this.env=env;this.sql=ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS drops(id TEXT PRIMARY KEY,digest TEXT UNIQUE NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,mode TEXT NOT NULL,ttl INTEGER NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL,purge INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS purge_idx ON drops(purge);
      CREATE TABLE IF NOT EXISTS rates(k TEXT PRIMARY KEY,n INTEGER NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS multipart(id TEXT PRIMARY KEY, upload_id TEXT, parts TEXT NOT NULL, lock TEXT);
      CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL);`);
  }
  one(q,...p){return this.sql.exec(q,...p).toArray()[0];}
  reserve(data,now,multipart=false){
    const {id,digest,name,size,mode,ttl}=data;
    return this.ctx.storage.transactionSync(()=>{
      const total=this.one('SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS bytes FROM drops');
      if(total.n>=MAX_ROWS)return fail(507,'保存件数が上限の'+MAX_ROWS+'件に達しています。不要なファイルを無効化し、削除処理が完了するまでお待ちください。');
      if(total.bytes+size>MAX_TOTAL)return fail(507,'保存容量が上限の'+(MAX_TOTAL/1e9)+'GBを超えます。不要なファイルを無効化し、削除処理が完了するまでお待ちください。');
      if(this.one('SELECT id FROM drops WHERE digest=?',digest))return fail(409,'コードの発行に失敗しました。もう一度お試しください。');
      this.sql.exec('INSERT INTO drops VALUES(?,?,?,?,?,?,?,?,?,?)',id,digest,name,size,mode,ttl,now,0,'pending',now+24*HOUR);
      if(multipart)this.sql.exec('INSERT INTO multipart VALUES(?,NULL,?,?)',id,'[]','init');
      return null;
    });
  }
  pending(id,now){return this.one("SELECT * FROM drops WHERE id=? AND state='pending' AND purge>?",id,now);}
  release(id,lock){
    this.ctx.storage.transactionSync(()=>{
      const mp=this.one('SELECT lock FROM multipart WHERE id=?',id);
      if(mp?.lock!==lock)return;
      this.sql.exec('UPDATE multipart SET lock=NULL WHERE id=?',id);
      // Revoked upload has no operation in flight; cleanup can now abort immediately.
      this.sql.exec("UPDATE drops SET purge=MIN(purge,?) WHERE id=? AND state='revoked'",Date.now(),id);
    });
  }
  async fetch(req){
    const action=new URL(req.url).pathname.slice(1), data=await req.json(), now=Date.now();
    switch(action){
      case 'auto-key-allowed':
        return this.one('SELECT id FROM drops LIMIT 1')?fail(503,'既存のCODE_SECRETが必要です。'):json({ok:true});
      case 'key-read':
      case 'key-init': {
        // This action is called only through REGISTRY's separate keys-v1 object, never a public API.
        this.sql.exec('CREATE TABLE IF NOT EXISTS key_material(id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)');
        const key=this.ctx.storage.transactionSync(()=>{
          const existing=this.one('SELECT value FROM key_material WHERE id=1');
          if(existing)return existing.value;
          if(action==='key-read')return null;
          const value=randomSecret();
          this.sql.exec('INSERT INTO key_material VALUES(1,?)',value);
          return value;
        });
        return json({key});
      }
      case 'session-create': {
        this.ctx.storage.transactionSync(()=>{
          this.sql.exec('DELETE FROM sessions WHERE expires<=? OR digest=?',now,data.old);
          this.sql.exec('INSERT INTO sessions VALUES(?,?)',data.digest,now+SESSION_AGE);
        });
        return json({ok:true});
      }
      case 'session-check':return this.one('SELECT digest FROM sessions WHERE digest=? AND expires>?',data.digest,now)?json({ok:true}):fail(401,'認証できません。');
      case 'session-delete':this.sql.exec('DELETE FROM sessions WHERE digest=?',data.digest);return json({ok:true});
      case 'rate': {
        const {kind,ip}=data, minute=Math.floor(now/60000), exp=(minute+2)*60000;
        const limit=kind==='owner'?8:20;
        const allowed=this.ctx.storage.transactionSync(()=>{
          const keys=[['ip:'+kind+':'+ip+':'+minute,limit],['global:'+kind+':'+minute,kind==='owner'?120:600]];
          if(keys.some(([k,n])=>(this.one('SELECT n FROM rates WHERE k=?',k)?.n??0)>=n))return false;
          for(const [k] of keys)this.sql.exec('INSERT INTO rates VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET n=n+1',k,exp);
          return true;
        });
        return allowed?json({ok:true}):new Response(JSON.stringify({error:'操作が多すぎます。時間を空けてください。'}),{status:429,headers:{...headers,'Content-Type':'application/json','Retry-After':'60'}});
      }
      case 'prepare': {
        return this.reserve(data,now)||json({ok:true});
      }
      case 'mp-start': {
        const error=this.reserve(data,now,true);
        if(error)return error;
        const id=data.id;
        try{
          const upload=await this.env.FILES.createMultipartUpload('files/'+id,{httpMetadata:{contentType:'application/octet-stream'}});
          if(!this.one('SELECT id FROM multipart WHERE id=?',id)){await upload.abort();return fail(409,'アップロードが無効になりました。');}
          this.sql.exec('UPDATE multipart SET upload_id=? WHERE id=?',upload.uploadId,id);
          this.release(id,'init');
          if(!this.pending(id,Date.now()))return fail(409,'アップロードが無効になりました。');
          return json({ok:true});
        }catch{
          this.sql.exec("UPDATE drops SET state='revoked',purge=? WHERE id=?",Date.now(),id);
          this.release(id,'init');
          return fail(503,'分割アップロードを開始できませんでした。');
        }
      }
      case 'mp-lock': {
        const {id,number,size}=data;
        return this.ctx.storage.transactionSync(()=>{
          const row=this.pending(id,now),mp=this.one('SELECT * FROM multipart WHERE id=?',id);
          if(!row||!mp?.upload_id)return fail(404,'アップロードが無効です。');
          const count=Math.ceil(row.size/PART_SIZE),expected=number===count?row.size-(count-1)*PART_SIZE:PART_SIZE;
          if(!Number.isInteger(number)||number<1||number>count||size!==expected)return fail(400,'パート番号・サイズが不正です。');
          const parts=JSON.parse(mp.parts);
          if(number<=parts.length)return json({done:true});
          if(number!==parts.length+1)return fail(400,'パート順序が不正です。');
          if(mp.lock)return fail(409,'パート処理中です。');
          const lock=crypto.randomUUID();
          this.sql.exec('UPDATE multipart SET lock=? WHERE id=?',lock,id);
          return json({uploadId:mp.upload_id,lock});
        });
      }
      case 'mp-record': {
        const {id,lock,number,etag}=data;
        return this.ctx.storage.transactionSync(()=>{
          const mp=this.one('SELECT * FROM multipart WHERE id=?',id);
          if(!mp||mp.lock!==lock)return fail(409,'パート処理が無効です。');
          const row=this.pending(id,now),parts=JSON.parse(mp.parts);
          if(!row){
            this.sql.exec('UPDATE multipart SET lock=NULL WHERE id=?',id);
            this.sql.exec("UPDATE drops SET purge=MIN(purge,?) WHERE id=? AND state='revoked'",now,id);
            return fail(404,'アップロードが無効です。');
          }
          if(number!==parts.length+1||typeof etag!=='string'||!etag||etag.length>256)return fail(400,'パート情報が不正です。');
          parts.push({partNumber:number,etag});
          this.sql.exec('UPDATE multipart SET parts=?,lock=NULL WHERE id=?',JSON.stringify(parts),id);
          return json({ok:true});
        });
      }
      case 'mp-unlock':this.release(data.id,data.lock);return json({ok:true});
      case 'mp-complete': {
        const {id,digest}=data;
        const state=this.ctx.storage.transactionSync(()=>{
          const row=this.pending(id,now),mp=this.one('SELECT * FROM multipart WHERE id=?',id);
          if(!row||!mp?.upload_id)return {error:'アップロードが無効です。'};
          const parts=JSON.parse(mp.parts);
          if(mp.lock)return {error:'アップロードを処理中です。'};
          if(parts.length!==Math.ceil(row.size/PART_SIZE))return {error:'ファイルの一部が未送信です。'};
          if(this.one('SELECT id FROM drops WHERE digest=?',digest))return {error:'コードの発行に失敗しました。もう一度お試しください。'};
          this.sql.exec("UPDATE multipart SET lock='complete' WHERE id=?",id);
          // Reserve the final digest before external I/O; not visible while pending.
          this.sql.exec('UPDATE drops SET digest=? WHERE id=?',digest,id);
          return {row,mp,parts};
        });
        if(state.error)return fail(409,state.error);
        try{
          let object;
          try{object=await this.env.FILES.resumeMultipartUpload('files/'+id,state.mp.upload_id).complete(state.parts);}
          catch(e){
            // Completion can succeed even if the response was lost. Unique object key + exact size.
            object=await this.env.FILES.head('files/'+id);
            if(!object)throw e;
          }
          if(object?.size!==state.row.size)throw Error('size');
          const activated=this.ctx.storage.transactionSync(()=>{
            const row=this.pending(id,Date.now()),mp=this.one('SELECT lock FROM multipart WHERE id=?',id);
            if(!row||mp?.lock!=='complete')return null;
            const expires=Date.now()+row.ttl*HOUR;
            this.sql.exec("UPDATE drops SET state='active',expires=?,purge=? WHERE id=?",expires,expires,id);
            this.sql.exec('DELETE FROM multipart WHERE id=?',id);
            return {name:row.name,size:row.size,mode:row.mode,expires};
          });
          if(!activated){this.release(id,'complete');return fail(409,'アップロードが無効です。');}
          return json(activated);
        }catch{
          this.release(id,'complete');
          return fail(503,'ファイルの結合に失敗しました。');
        }
      }
      case 'activate': {
        const row=this.one("SELECT * FROM drops WHERE id=? AND state='pending' AND purge>?",data.id,now);
        if(!row||this.one('SELECT id FROM multipart WHERE id=?',data.id))return fail(409,'Upload expired');
        const expires=now+row.ttl*HOUR;
        this.sql.exec("UPDATE drops SET state='active',expires=?,purge=? WHERE id=?",expires,expires,row.id);
        return json({expires});
      }
      case 'lookup':
      case 'claim': {
        // No await between selection and state change; SQL transaction enforces one-time claims.
        const row=this.ctx.storage.transactionSync(()=>{
          const item=this.one("SELECT * FROM drops WHERE digest=? AND state='active' AND expires>?",data.digest,now);
          if(!item)return null;
          if(action==='claim'){
            const grace=item.size>MAX_SINGLE?6*HOUR:HOUR;
            if(item.mode==='secure')this.sql.exec("UPDATE drops SET state='consumed',purge=? WHERE id=?",now+grace,item.id);
            else if(item.size>MAX_SINGLE)this.sql.exec('UPDATE drops SET purge=MAX(purge,?) WHERE id=?',now+grace,item.id);
          }
          return item;
        });
        return row?json(row):unavailable();
      }
      case 'list':return json({files:this.sql.exec('SELECT id,name,size,mode,created,expires,state FROM drops ORDER BY created DESC').toArray()});
      case 'revoke': {
        this.ctx.storage.transactionSync(()=>{
          const mp=this.one('SELECT * FROM multipart WHERE id=?',data.id);
          // Part uploads cannot publish an object; abort even if a disconnected client left a part lock.
          if(mp&&(!mp.lock||(mp.upload_id&&mp.lock!=='init'&&mp.lock!=='complete')))this.sql.exec("UPDATE drops SET state='revoked',purge=? WHERE id=?",now,data.id);
          else if(mp)this.sql.exec("UPDATE drops SET state='revoked' WHERE id=?",data.id);
          else this.sql.exec("UPDATE drops SET state='revoked',purge=CASE WHEN state IN ('pending','revoked') THEN purge ELSE ? END WHERE id=?",now,data.id);
        });
        return json({ok:true});
      }
      case 'cleanup': {
        this.sql.exec('DELETE FROM rates WHERE expires<=?',now);
        this.sql.exec('DELETE FROM sessions WHERE expires<=?',now);
        // Also recover revoked part locks left by earlier versions.
        this.sql.exec("UPDATE drops SET purge=MIN(purge,?) WHERE state='revoked' AND id IN (SELECT id FROM multipart WHERE upload_id IS NOT NULL AND (lock IS NULL OR lock NOT IN ('init','complete')))",now);
        const rows=this.sql.exec('SELECT id FROM drops WHERE purge<=? LIMIT 100',now).toArray();
        for(const row of rows){
          try{
            // Expired reservations may be abandoned even if a Worker crashed holding a lock.
            this.sql.exec("UPDATE drops SET state='revoked' WHERE id=? AND purge<=?",row.id,now);
            const mp=this.one('SELECT * FROM multipart WHERE id=?',row.id);
            if(mp?.upload_id){
              try{await this.env.FILES.resumeMultipartUpload('files/'+row.id,mp.upload_id).abort();}
              catch(e){if(!/10024|NoSuchUpload|does not exist/i.test(String(e?.message??e)))throw e;}
            }
            await this.env.FILES.delete('files/'+row.id);
            this.ctx.storage.transactionSync(()=>{
              this.sql.exec('DELETE FROM multipart WHERE id=?',row.id);
              this.sql.exec('DELETE FROM drops WHERE id=? AND purge<=?',row.id,now);
            });
          }catch{/* retry next cron */}
        }
        return json({ok:true});
      }
      default:return fail(404,'Not found');
    }
  }
}
