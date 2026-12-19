import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function harness(){
  const elements=new Map(),uploads=[],api=[];
  function element(id){
    if(!elements.has(id)){
      const events={},properties={};
      elements.set(id,{hidden:false,disabled:false,value:'',textContent:'',dataset:{},events,properties,
        style:{setProperty(k,v){properties[k]=v;}},addEventListener(k,fn){events[k]=fn;},
        querySelector(){return element(id+'-button');},replaceChildren(){},append(){},reset(){},className:''});
    }
    return elements.get(id);
  }
  let finishComplete;
  function response(data,status=200){return {ok:status<400,status,json:async()=>data};}
  const context={
    document:{getElementById:element,createElement:()=>({textContent:'',append(){}})},
    location:{pathname:'/owner'},FormData:class{get(){return 'secure';}},
    fetch:async(path)=>{api.push(path);
      if(path.endsWith('/list'))return response({files:[]});
      if(path.endsWith('/start'))return response({id:'id',partSize:50000000,partCount:3});
      if(path.endsWith('/complete'))return new Promise(resolve=>{finishComplete=()=>resolve(response({code:'ABCD1234EFGH'}));});
      return response({ok:true});
    },
    XMLHttpRequest:class{
      constructor(){this.upload={};}
      open(method,path){this.path=path;}
      setRequestHeader(){}
      send(bytes){this.bytes=bytes;uploads.push(this);}
      step(f){this.upload.onprogress({lengthComputable:true,loaded:Math.round(this.bytes.size*f)});}
      finish(status=201){this.status=status;this.responseText=JSON.stringify(status>=400?{error:'保存容量が上限の10GBを超えます。'}:this.path.endsWith('/part')?{ok:true}:{code:'ABCD1234EFGH'});this.onload();this.onloadend();}
      abort(){this.onabort();this.onloadend();}
    },
    console,setTimeout,clearTimeout
  };
  runInNewContext(source,context);await tick();
  const begin=async size=>{
    element('file').files=[{name:'test.bin',size,slice(a,b){return {size:b-a};}}];element('ttl').value='1';
    const result=element('upload').events.submit({preventDefault(){},target:{}});
    await tick();return {result};
  };
  return {element,uploads,api,begin,complete:()=>finishComplete()};
}
test('camel follows byte progress; only successful publication unloads box',async()=>{
 const h=await harness(),{result}=await h.begin(1000),d=h.element('delivery');
 assert.equal(d.hidden,false);assert.equal(d.dataset.state,'waiting');
 h.uploads[0].step(.45);assert.equal(d.dataset.state,'walking');assert.equal(d.properties['--delivery-position'],'45%');assert.equal(h.element('progress-percent').textContent,'45%');
 h.uploads[0].step(1);assert.equal(d.dataset.state,'waiting');assert.equal(h.element('issued').hidden,true);
 h.uploads[0].finish();await result;
 assert.equal(d.dataset.state,'success');assert.equal(h.element('issued').hidden,false);assert.equal(d.hidden,false);
 const next=await h.begin(1000);h.uploads[1].finish(507);await next.result;assert.equal(d.dataset.state,'stopped');assert.equal(h.element('issued').hidden,true);
});
test('multipart waits at 100% until completion and stops on cancel',async()=>{
 const h=await harness(),{result}=await h.begin(100000001),d=h.element('delivery');
 for(let i=0;i<3;i++){h.uploads[i].step(1);h.uploads[i].finish();await tick();}
 assert.equal(d.dataset.state,'waiting');assert.equal(h.element('progress-percent').textContent,'100%');assert.equal(h.element('issued').hidden,true);
 h.complete();await result;assert.equal(d.dataset.state,'success');
 const next=await h.begin(100000001);
 h.uploads[3].step(.2);h.element('cancel-upload').onclick();await next.result;
 assert.equal(d.dataset.state,'stopped');assert.equal(h.element('issued').hidden,true);assert.ok(h.api.includes('/api/owner/revoke'));
});
