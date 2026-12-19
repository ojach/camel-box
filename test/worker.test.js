import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker,{Registry,generateCode,normalizeCode,disposition,MAX_FILE,MAX_SINGLE,PART_SIZE,equalToken} from '../src/worker.js';
const OWNER='a'.repeat(64), SECRET='b'.repeat(64), origin='https://box.example';
function storageFor(db){
 const sql={exec(q,...params){if(!params.length&&q.includes(';')){db.exec(q);return{toArray:()=>[]};}const s=db.prepare(q);return{toArray:()=>q.trim().toUpperCase().startsWith('SELECT')?s.all(...params):[] ,...(q.trim().toUpperCase().startsWith('SELECT')?{}:(s.run(...params),{}))};}};
 const storage={sql,transactionSync(fn){db.exec('BEGIN');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}};
 return storage;
}
function harness(){
 const db=new DatabaseSync(':memory:'),keyDb=new DatabaseSync(':memory:');
 const storage=storageFor(db),keyStorage=storageFor(keyDb);
 const bucket=new Map(),uploads=new Map();
 const env={OWNER_TOKEN:OWNER,CODE_SECRET:SECRET,FILES:{async put(k,stream){const v=await new Response(stream).arrayBuffer();bucket.set(k,v);return{size:v.byteLength};},async get(k){const v=bucket.get(k);return v?{body:v.large?new Uint8Array([1]):v,size:v.byteLength}:null;},async delete(k){bucket.delete(k);},
 async head(k){const v=bucket.get(k);return v?{size:v.byteLength}:null;},
 async createMultipartUpload(k){const id=crypto.randomUUID();uploads.set(id,{k,parts:new Map()});return{uploadId:id};},
 resumeMultipartUpload(k,id){const get=()=>{const u=uploads.get(id);if(!u||u.k!==k)throw Error('10024 NoSuchUpload');return u;};return{
   async uploadPart(n,stream){const u=get();let size=0;for await(const chunk of stream)size+=chunk.byteLength;const etag=crypto.randomUUID();u.parts.set(n,{size,etag});return{partNumber:n,etag};},
   async complete(parts){const u=get();let size=0;for(const p of parts){const actual=u.parts.get(p.partNumber);assert.equal(actual.etag,p.etag);size+=actual.size;}bucket.set(k,{byteLength:size,large:true});uploads.delete(id);return{size};},
   async abort(){get();uploads.delete(id);}
 };}
 }};
 const reg=new Registry({storage},env);
 let keyReg=new Registry({storage:keyStorage},env);
 env.REGISTRY={idFromName:x=>x,get:id=>({fetch:(url,options)=>(id==='keys-v1'?keyReg:reg).fetch(new Request(url,options))})};
 const restartKeys=()=>{keyReg=new Registry({storage:keyStorage},env);};
 const post=(path,body='',extra={})=>worker.fetch(new Request(origin+path,{method:'POST',headers:{Origin:origin,'CF-Connecting-IP':'192.0.2.1',...extra},body}),env,{});
 const owner=(path,body='{}',extra={})=>post('/api/owner/'+path,body,{Authorization:'Bearer '+OWNER,...extra});
 const upload=(mode='secure')=>owner('upload','hello',{'Content-Length':'5','X-File-Name':encodeURIComponent('資料.txt'),'X-Drop-Mode':mode,'X-TTL-Hours':'1'});
 const lookup=c=>post('/api/lookup',JSON.stringify({code:c}));const download=c=>post('/api/download',new URLSearchParams({code:c}));
 return{env,db,keyDb,restartKeys,bucket,uploads,post,owner,upload,lookup,download,reg};
}
test('code format, entropy source and safe attachment header',()=>{
 for(let i=0;i<200;i++){const c=generateCode();assert.equal(c.length,12);assert.equal(normalizeCode(c),c);}
 assert.equal(normalizeCode('abcd efgh jkmn'),'ABCDEFGHJKMN');
 assert.equal(normalizeCode('IIIIIIIIIIII'),null);
 assert.equal(equalToken(OWNER,OWNER),true);assert.equal(equalToken(OWNER,SECRET),false);
 assert.ok(!disposition('a\r\n<script>.html').includes('\r'));assert.match(disposition('資料.txt'),/^attachment;/);
});
test('unauthorized and cross-origin upload rejected, incorrect credentials rate limited',async()=>{
 const h=harness();assert.equal((await h.post('/api/owner/upload','hello')).status,401);
 assert.equal((await h.owner('list','{}',{Origin:'https://other.example'})).status,403);
 for(let i=0;i<7;i++)assert.equal((await h.post('/api/owner/list','{}')).status,401);
 assert.equal((await h.post('/api/owner/list','{}')).status,429);
 assert.equal((await h.owner('list')).status,200);
});
test('configuration fails closed and oversized uploads refused',async()=>{
 const h=harness();h.env.CODE_SECRET='';assert.equal((await h.owner('list')).status,503);h.env.CODE_SECRET=SECRET;
 assert.equal((await h.owner('upload','a',{'Content-Length':String(MAX_FILE+1)})).status,413);
});
test('secure code is hashed, metadata available, concurrent downloads only one success',async()=>{
 const h=harness(),r=await h.upload();assert.equal(r.status,201);const {code}=await r.json();
 assert.equal(h.db.prepare('SELECT digest FROM drops').get().digest.length,64);
 assert.notEqual(h.db.prepare('SELECT digest FROM drops').get().digest,code);
 const meta=await (await h.lookup(code)).json();assert.equal(meta.name,'資料.txt');assert.equal(meta.id,undefined);assert.equal(meta.digest,undefined);
 const results=await Promise.all([h.download(code),h.download(code)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,404]);assert.equal(await results.find(r=>r.status===200).text(),'hello');
 assert.equal((await h.lookup(code)).status,404);
});
test('easy code can download twice, revocation prevents access and cleanup deletes object',async()=>{
 const h=harness(),{id,code}=await (await h.upload('easy')).json();
 for(let n=0;n<2;n++)assert.equal(await (await h.download(code)).text(),'hello');
 assert.equal((await h.owner('revoke',JSON.stringify({id}))).status,200);
 assert.equal((await h.download(code)).status,404);
 await h.reg.fetch(new Request('https://internal/cleanup',{method:'POST',body:'{}'}));assert.equal(h.bucket.size,0);
});
test('expiry denies requests and public quota applies',async()=>{
 const h=harness(),{id,code}=await (await h.upload('easy')).json();
 h.db.prepare('UPDATE drops SET expires=0,purge=0 WHERE id=?').run(id);
 for(let i=0;i<20;i++)assert.equal((await h.lookup(code)).status,404);
 assert.equal((await h.lookup(code)).status,429);
});

const start=(h,size=MAX_SINGLE+1,mode='secure')=>h.owner('multipart/start',JSON.stringify({name:'large.mp4',size,mode,ttl:1}));
const sendPart=(h,id,n,body,size=body.size??body.length)=>h.owner('multipart/part',body,{'Content-Length':String(size),'X-Upload-Id':id,'X-Part-Number':String(n)});
const complete=(h,id)=>h.owner('multipart/complete',JSON.stringify({id}));
const cleanup=h=>h.reg.fetch(new Request('https://internal/cleanup',{method:'POST',body:'{}'}));
test('multipart owner authentication and maximum size boundaries',async()=>{
 const h=harness();
 assert.equal((await h.post('/api/owner/multipart/start','{}')).status,401);
 assert.equal((await h.post('/api/owner/multipart/part','x')).status,401);
 assert.equal((await h.post('/api/owner/multipart/complete','{}')).status,401);
 assert.equal((await start(h,MAX_FILE+1)).status,413);
 assert.equal((await start(h,MAX_SINGLE)).status,413);
 const r=await start(h,MAX_FILE);assert.equal(r.status,201);const d=await r.json();assert.equal(d.partCount,100);assert.equal(d.code,undefined);
 assert.equal((await start(h,MAX_FILE)).status,201);
 assert.equal((await start(h,MAX_SINGLE+1)).status,507);
 assert.equal((await h.owner('upload','x',{'Content-Length':String(MAX_SINGLE+1)})).status,413);
});
test('multipart exact sizes, sequential parts, retry, no early publication, secure one-time download',async()=>{
 const h=harness(),r=await start(h);assert.equal(r.status,201);const {id,partCount}=await r.json();assert.equal(partCount,3);
 assert.equal((await complete(h,id)).status,409);
 assert.equal((await sendPart(h,id,1,'x')).status,400);
 const first=new Blob([new Uint8Array(PART_SIZE)]);
 assert.equal((await sendPart(h,id,2,first)).status,400);
 const lockResp=await h.reg.fetch(new Request('https://internal/mp-lock',{method:'POST',body:JSON.stringify({id,number:1,size:PART_SIZE})}));
 const lock=await lockResp.json();assert.equal((await sendPart(h,id,1,first)).status,409);
 await h.reg.fetch(new Request('https://internal/mp-unlock',{method:'POST',body:JSON.stringify({id,lock:lock.lock})}));
 assert.equal((await sendPart(h,id,1,first)).status,200);
 assert.equal((await sendPart(h,id,1,first)).status,200); // committed-part retry
 assert.equal((await sendPart(h,id,2,first)).status,200);
 assert.equal((await sendPart(h,id,3,'x')).status,200);
 const done=await complete(h,id);assert.equal(done.status,201);const d=await done.json();assert.equal(d.size,MAX_SINGLE+1);
 assert.equal(h.uploads.size,0);assert.equal(h.db.prepare('SELECT COUNT(*) n FROM multipart').get().n,0);
 assert.equal((await h.lookup(d.code)).status,200);
 const results=await Promise.all([h.download(d.code),h.download(d.code)]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,404]);
 assert.ok(h.db.prepare('SELECT purge FROM drops').get().purge>Date.now()+5*3600000);
});
test('multipart revoke/expiry abort unfinished upload and release quota',async()=>{
 const h=harness(),{id}=await (await start(h,MAX_FILE)).json();
 assert.equal(h.uploads.size,1);
 const body=JSON.stringify({id});
 assert.equal((await h.owner('revoke',body)).status,200);
 assert.equal((await complete(h,id)).status,409);
 await cleanup(h);assert.equal(h.uploads.size,0);assert.equal(h.db.prepare('SELECT COUNT(*) n FROM drops').get().n,0);
 const second=await (await start(h,MAX_FILE)).json();
 h.db.prepare('UPDATE drops SET purge=0 WHERE id=?').run(second.id);
 await cleanup(h);assert.equal(h.uploads.size,0);assert.equal(h.db.prepare('SELECT COUNT(*) n FROM multipart').get().n,0);
});
test('revoking a locked multipart upload aborts at next cleanup even without unlock',async()=>{
 const h=harness(),{id}=await (await start(h)).json(),r=await h.reg.fetch(new Request('https://internal/mp-lock',{method:'POST',body:JSON.stringify({id,number:1,size:PART_SIZE})}));
 const {lock}=await r.json();const body=JSON.stringify({id});
 await h.owner('revoke',body);await h.owner('revoke',body);await cleanup(h);assert.equal(h.uploads.size,0);
 assert.equal(h.db.prepare('SELECT COUNT(*) n FROM drops').get().n,0);
 const late=await h.reg.fetch(new Request('https://internal/mp-record',{method:'POST',body:JSON.stringify({id,lock,number:1,etag:'late'})}));
 assert.equal(late.status,409);assert.equal((await complete(h,id)).status,409);
});
test('legacy SQLite table migrates in place and existing data remains accessible',async()=>{
 const h=harness(),{code}=await (await h.upload('easy')).json();
 h.db.exec('DROP TABLE multipart');
 // Instantiate registry over existing persistent schema, as deployment does.
 const sql=h.reg.sql,storage={sql,transactionSync:fn=>h.reg.ctx.storage.transactionSync(fn)};
 const reg=new Registry({storage},h.env);
 h.env.REGISTRY={idFromName:x=>x,get:()=>({fetch:(url,options)=>reg.fetch(new Request(url,options))})};
 assert.equal((await h.lookup(code)).status,200);assert.equal(await (await h.download(code)).text(),'hello');
 assert.equal((await start(h)).status,201);
});
test('multipart transient part error unlocks, lost R2 completion response recovers, Easy Drop stays valid',async()=>{
 const h=harness(),{id}=await (await start(h,MAX_SINGLE+1,'easy')).json();
 const orig=h.env.FILES.resumeMultipartUpload;let failPart=true,loseComplete=true;
 h.env.FILES.resumeMultipartUpload=(...args)=>{
   const u=orig(...args);
   return {...u,async uploadPart(n,stream){if(failPart){failPart=false;throw Error('temporary');}return u.uploadPart(n,stream);},
    async complete(parts){const result=await u.complete(parts);if(loseComplete){loseComplete=false;throw Error('lost response');}return result;}};
 };
 const part=new Blob([new Uint8Array(PART_SIZE)]);
 assert.equal((await sendPart(h,id,1,part)).status,503);
 assert.equal((await sendPart(h,id,1,part)).status,200);
 assert.equal((await sendPart(h,id,2,part)).status,200);
 assert.equal((await sendPart(h,id,3,'x')).status,200);
 const done=await complete(h,id);assert.equal(done.status,201);const {code}=await done.json();
 for(let i=0;i<2;i++)assert.equal((await h.download(code)).status,200);
 assert.equal((await h.lookup(code)).status,200);
 assert.ok(h.db.prepare('SELECT purge FROM drops').get().purge>Date.now()+5*3600000);
});

test('old revoked part lock is collected, transient abort retries without losing reservation',async()=>{
 const h=harness(),{id}=await (await start(h)).json();
 await h.reg.fetch(new Request('https://internal/mp-lock',{method:'POST',body:JSON.stringify({id,number:1,size:PART_SIZE})}));
 h.db.prepare("UPDATE drops SET state='revoked',purge=? WHERE id=?").run(Date.now()+24*3600000,id);
 const orig=h.env.FILES.resumeMultipartUpload;let fail=true;
 h.env.FILES.resumeMultipartUpload=(...args)=>{const u=orig(...args);return {...u,async abort(){if(fail){fail=false;throw Error('temporary');}return u.abort();}};};
 await cleanup(h);assert.equal(h.uploads.size,1);assert.equal(h.db.prepare('SELECT COUNT(*) n FROM drops').get().n,1);
 await cleanup(h);assert.equal(h.uploads.size,0);assert.equal(h.db.prepare('SELECT COUNT(*) n FROM drops').get().n,0);
});
test('session cookie authenticates owner, rejects bad credentials and cross-origin, logout revokes',async()=>{
 const h=harness(),r=await h.owner('login');assert.equal(r.status,200);
 const set=r.headers.get('Set-Cookie');assert.match(set,/^__Host-camel-session=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=86400; Secure$/);
 const cookie=set.split(';')[0],value=cookie.split('=')[1];
 assert.notEqual(value,OWNER);assert.notEqual(h.db.prepare('SELECT digest FROM sessions').get().digest,value);
 const req=(path,extra={})=>h.post('/api/owner/'+path,'{}',{Cookie:cookie,...extra});
 assert.equal((await req('list')).status,200);
 assert.equal((await req('login')).status,401);
 assert.equal((await req('list',{Origin:'https://other.example'})).status,403);
 assert.equal((await req('list',{Authorization:'Bearer '+SECRET})).status,401);
 assert.equal((await req('list',{Cookie:cookie+'0'})).status,401);
 const upload=await h.post('/api/owner/upload','hello',{Cookie:cookie,'Content-Length':'5','X-File-Name':'test.txt','X-Drop-Mode':'easy','X-TTL-Hours':'1'});assert.equal(upload.status,201);
 const logout=await req('logout');assert.equal(logout.status,200);assert.match(logout.headers.get('Set-Cookie'),/Max-Age=0/);
 assert.equal((await req('list')).status,401);
});
test('session expires server-side, rotation invalidates former sessions, local HTTP cookie works',async()=>{
 const h=harness(),r=await h.owner('login');
 const cookie=r.headers.get('Set-Cookie').split(';')[0];
 const list=()=>h.post('/api/owner/list','{}',{Cookie:cookie});
 h.env.OWNER_TOKEN='c'.repeat(64);assert.equal((await list()).status,401);
 h.env.OWNER_TOKEN=OWNER;h.db.exec('UPDATE sessions SET expires=0');assert.equal((await list()).status,401);
 await cleanup(h);assert.equal(h.db.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);
 const local='http://127.0.0.1:8787';
 const login=await worker.fetch(new Request(local+'/api/owner/login',{method:'POST',headers:{Origin:local,Authorization:'Bearer '+OWNER},body:'{}'}),h.env,{});
 assert.equal(login.status,200);const set=login.headers.get('Set-Cookie');assert.match(set,/^camel-local-session=/);assert.ok(!set.includes('; Secure'));
 assert.equal((await worker.fetch(new Request(local+'/api/owner/list',{method:'POST',headers:{Origin:local,Cookie:set.split(';')[0]},body:'{}'}),h.env,{})).status,200);
});

test('storage bytes, item count and code conflicts return distinct messages',async()=>{
 const h=harness();
 await start(h,MAX_FILE);await start(h,MAX_FILE);
 const full=await start(h,MAX_SINGLE+1);
 assert.equal(full.status,507);assert.match((await full.json()).error,/保存容量が上限の10GB/);
 const single=await h.upload();assert.equal(single.status,507);assert.match((await single.json()).error,/保存容量が上限の10GB/);
 const h2=harness();
 const prepare=(digest)=>h2.reg.fetch(new Request('https://internal/prepare',{method:'POST',body:JSON.stringify({id:crypto.randomUUID(),digest,name:'test',size:1,mode:'easy',ttl:1})}));
 assert.equal((await prepare('duplicate')).status,200);
 const duplicate=await prepare('duplicate');assert.equal(duplicate.status,409);assert.match((await duplicate.json()).error,/コードの発行に失敗/);
 for(let i=0;i<99;i++)assert.equal((await prepare('test'+i)).status,200);
 const count=await h2.upload();assert.equal(count.status,507);assert.match((await count.json()).error,/保存件数が上限の100件/);
 const countMp=await start(h2);assert.equal(countMp.status,507);assert.match((await countMp.json()).error,/保存件数が上限の100件/);
});
test('multipart completion distinguishes incomplete parts and code collision',async()=>{
 const h=harness(),{id}=await (await start(h)).json();
 const incomplete=await complete(h,id);assert.equal(incomplete.status,409);assert.match((await incomplete.json()).error,/未送信/);
 const other=await h.upload();assert.equal(other.status,201);
 const digest=h.db.prepare("SELECT digest FROM drops WHERE state='active'").get().digest;
 h.db.prepare('UPDATE multipart SET parts=? WHERE id=?').run(JSON.stringify([1,2,3].map(partNumber=>({partNumber,etag:'mock'}))),id);
 const duplicate=await h.reg.fetch(new Request('https://internal/mp-complete',{method:'POST',body:JSON.stringify({id,digest})}));
 assert.equal(duplicate.status,409);assert.match((await duplicate.json()).error,/コードの発行に失敗/);
 assert.equal(h.db.prepare('SELECT lock FROM multipart WHERE id=?').get(id).lock,null);
});


test('one chosen password initializes a persistent separate key and supports Unicode login',async()=>{
 const h=harness(),password='自分だけの長いパスワード2026！';
 h.env.OWNER_TOKEN=password;delete h.env.CODE_SECRET;
 const login=()=>h.post('/api/owner/login',JSON.stringify({password}),{'Content-Type':'application/json'});
 const results=await Promise.all([login(),login(),login()]);
 for(const r of results)assert.equal(r.status,200);
 const key=h.keyDb.prepare('SELECT value FROM key_material').get().value;
 assert.match(key,/^[a-f0-9]{64}$/);
 assert.equal(h.keyDb.prepare('SELECT COUNT(*) n FROM key_material').get().n,1);
 assert.equal(h.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='key_material'").get().n,0);
 const cookie=results[0].headers.get('Set-Cookie').split(';')[0];
 const list=()=>h.post('/api/owner/list','{}',{Cookie:cookie});
 assert.equal((await list()).status,200);
 const uploaded=await h.post('/api/owner/upload','hello',{Cookie:cookie,'Content-Length':'5','X-File-Name':'test.txt','X-Drop-Mode':'easy','X-TTL-Hours':'1'});
 assert.equal(uploaded.status,201);const {code}=await uploaded.json();
 h.restartKeys();
 assert.equal((await list()).status,200);
 assert.equal(await (await h.download(code)).text(),'hello');
 assert.equal(h.keyDb.prepare('SELECT value FROM key_material').get().value,key);
 // Password rotation invalidates sessions, but must not invalidate receiving codes.
 h.env.OWNER_TOKEN='another strong password 2026';
 assert.equal((await list()).status,401);assert.equal((await h.lookup(code)).status,200);
 assert.equal((await h.post('/api/owner/login',JSON.stringify({password}))).status,401);
 const newLogin=await h.post('/api/owner/login',JSON.stringify({password:h.env.OWNER_TOKEN}));assert.equal(newLogin.status,200);
 const newCookie=newLogin.headers.get('Set-Cookie').split(';')[0];
 const logout=await h.post('/api/owner/logout','{}',{Cookie:newCookie});assert.equal(logout.status,200);
 assert.equal((await h.post('/api/owner/list','{}',{Cookie:newCookie})).status,401);
});
test('automatic code key is never exposed to public or owner URLs, wrong passwords are limited',async()=>{
 const h=harness();delete h.env.CODE_SECRET;h.env.OWNER_TOKEN='a long private passphrase 2026';
 for(const path of ['/api/key-read','/api/key-init','/api/owner/key-read','/api/owner/key-init']){
   const r=await h.post(path,'{}');assert.ok([401,404].includes(r.status));assert.ok(!('key' in await r.json()));
 }
 for(let i=0;i<6;i++)assert.equal((await h.post('/api/owner/login',JSON.stringify({password:'incorrect passphrase 2026'}))).status,401);
 assert.equal((await h.post('/api/owner/login',JSON.stringify({password:'incorrect passphrase 2026'}))).status,429);
 assert.equal((await h.post('/api/owner/login',JSON.stringify({password:h.env.OWNER_TOKEN}),{Origin:'https://other.example'})).status,403);
 const good=await h.post('/api/owner/login',JSON.stringify({password:h.env.OWNER_TOKEN}));assert.equal(good.status,200);
 const cookie=good.headers.get('Set-Cookie').split(';')[0];
 for(const path of ['/api/owner/key-read','/api/owner/key-init']){
   const r=await h.post(path,'{}',{Cookie:cookie});assert.equal(r.status,404);assert.ok(!('key' in await r.json()));
 }
});
test('invalid or too-short password settings fail closed; removed legacy key cannot silently replace existing codes',async()=>{
 const h=harness();for(const password of ['short','REPLACE_ME',' '.repeat(16),' trailing space 2026 ','a'.repeat(129)]){h.env.OWNER_TOKEN=password;assert.equal((await h.post('/api/owner/login',JSON.stringify({password}))).status,503);}
 h.env.OWNER_TOKEN=OWNER;
 const {code}=await (await h.upload('easy')).json();delete h.env.CODE_SECRET;
 assert.equal((await h.lookup(code)).status,503);
 assert.equal(h.keyDb.prepare('SELECT COUNT(*) n FROM key_material').get().n,0);
 h.env.CODE_SECRET=SECRET;assert.equal(await (await h.download(code)).text(),'hello');
});
test('new one-password configuration also supports multipart, completion and receiving',async()=>{
 const h=harness();delete h.env.CODE_SECRET;h.env.OWNER_TOKEN='a separate long phrase 2026';
 const login=await h.post('/api/owner/login',JSON.stringify({password:h.env.OWNER_TOKEN}));assert.equal(login.status,200);
 const Cookie=login.headers.get('Set-Cookie').split(';')[0];
 const req=(end,body,extra={})=>h.post('/api/owner/'+end,body,{Cookie,...extra});
 const start=await req('multipart/start',JSON.stringify({name:'test.bin',size:MAX_SINGLE+1,mode:'easy',ttl:1}));assert.equal(start.status,201);
 const {id}=await start.json(),part=new Blob([new Uint8Array(PART_SIZE)]);
 for(let n=1;n<=3;n++){
   const bytes=n===3?'x':part;
   assert.equal((await req('multipart/part',bytes,{'Content-Length':String(n===3?1:PART_SIZE),'X-Upload-Id':id,'X-Part-Number':String(n)})).status,200);
 }
 const done=await req('multipart/complete',JSON.stringify({id}));assert.equal(done.status,201);
 h.restartKeys();const {code}=await done.json();assert.equal((await h.lookup(code)).status,200);assert.equal((await h.download(code)).status,200);
});
