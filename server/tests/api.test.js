import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {monthNow} from '../billing.js';
test('protected monthly statement workflow and safe SMS preview',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'imara-test-'));
 const port=19000+Math.floor(Math.random()*10000),base='http://127.0.0.1:'+port+'/api',password='integration-test-only-strong-password';
 const server=spawn(process.execPath,['index.js'],{cwd:new URL('../',import.meta.url),env:{...process.env,PORT:String(port),DATA_FILE:path.join(temp,'workspace.json'),ADMIN_PASSWORD:password,SMS_MODE:'preview',SMS_SCHEDULE_ENABLED:'false'},stdio:'ignore'});
 let token;
 const call=async(url,body,method=body===undefined?'GET':'POST',auth=true)=>{
  const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(auth&&token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,body:await r.json()};
 };
 try{
  let ready=false;for(let i=0;i<60;i++){try{if((await call('/health')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,'API did not start');
  assert.equal((await call('/state')).status,401);
  assert.equal((await call('/login',{password:'wrong'})).status,401);
  token=(await call('/login',{password})).body.token;assert.ok(token);
  const input={property:{name:'California'},tenants:[{name:'Sample',unit:'Test Unit',rent:10000,phone:'0700000000'}]};
  const imported=(await call('/import',input)).body;assert.equal(imported.added,1);
  assert.equal((await call('/import',input)).body.added,0);
  const p=monthNow();
  assert.equal((await call('/billing/generate',{propertyId:imported.propertyId,month:p})).body.count,1);
  const url='/statements?'+new URLSearchParams({month:p,propertyId:imported.propertyId});
  const statement=(await call(url)).body.statements[0];assert.equal(statement.balance,10000);
  assert.equal((await call('/invoices/'+statement.invoiceId+'/water',{water:500},'PUT')).status,200);
  assert.equal((await call('/payments/record',{invoiceId:statement.invoiceId,amount:2000,method:'Cash',reference:'MANUAL-TEST'})).status,201);
  const revised=(await call(url)).body.statements[0];assert.deepEqual([revised.rent,revised.water,revised.paid,revised.balance],[10000,500,2000,8500]);
  const message=await call('/sms/send',{month:p,tenantIds:[revised.tenantId],confirm:true});assert.equal(message.body.results[0].status,'preview');
  assert.equal((await call('/reset',{})).status,409);
  assert.equal((await call('/properties/'+imported.propertyId+'/schedule',{day:1,enabled:true},'PUT')).status,400);
  assert.equal((await call('/state',undefined,'GET',false)).status,401);
 }finally{server.kill();await new Promise(r=>server.once('exit',r));await fs.rm(temp,{recursive:true,force:true});}
});
