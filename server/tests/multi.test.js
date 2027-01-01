import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate,Store} from '../store.js';
import {createApp} from '../multi-app.js';
import {monthNow} from '../billing.js';
import {followingMonth} from '../auto-billing.js';
const ownerPassword='test-owner-password-only';
const accountPassword='test-account-password-only';
async function database(){
 const url=process.env.RENTFLOW_TEST_DATABASE_URL;
 if(url){
  assert.equal(process.env.RENTFLOW_TEST_ALLOW_NEON,'true','Confirm isolated test database explicitly');
  const admin=new pg.Pool({connectionString:url,max:1});
  const schema='rf_test_'+crypto.randomBytes(8).toString('hex');
  await admin.query('CREATE SCHEMA '+schema);
  const db=new pg.Pool({connectionString:url,options:'-c search_path='+schema,max:5});
  return {db,close:async()=>{await db.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();},label:'Neon test database'};
 }
 const engine=new PGlite();await engine.waitReady;
 let tail=Promise.resolve();
 async function connect(){const previous=tail;let release;tail=new Promise(r=>release=r);await previous;return {query:(sql,params)=>engine.query(sql,params),release};}
 return {db:{connect,query:async(sql,params)=>{const c=await connect();try{return await c.query(sql,params);}finally{c.release();}}},close:()=>engine.close(),label:'embedded PostgreSQL'};
}
test('multi-user end-to-end: account provisioning, financial isolation, tenant portal, SMS, suspension',async t=>{
 const {db,close,label}=await database();t.diagnostic(label);
 const env={ADMIN_EMAIL:'owner@example.test',ADMIN_NAME:'Platform Owner',ADMIN_PASSWORD:ownerPassword,SMS_PROVIDER:'hashsms',SMS_MODE:'live',SMS_LIVE_ENABLED:'true',HASHSMS_API_KEY:'mock-key',SMS_SCHEDULE_ENABLED:'false'};
 const allSends=[];let server,statusAttempts=0,walletCalls=0;
 try{
  await migrate(db);await migrate(db);const store=new Store(db);await store.bootstrap(env);await store.bootstrap(env);
  const {app}=createApp(store,{env,providerSend:async(s,e)=>{allSends.push({tenantId:s.tenantId,mode:e.SMS_MODE,text:s.text});return e.SMS_MODE==='preview'?{status:'preview',providerId:null}:{status:'accepted',providerId:'mock-'+s.tenantId,cost:0.7,units:2};},providerStatus:async()=>{statusAttempts++;if(statusAttempts===1)throw Error('private mock-key');return statusAttempts===2?{status:'submitted',providerStatus:'queued'}:{status:'delivered',providerStatus:'delivered'};},providerBalance:async()=>{walletCalls++;return {kind:'kes',balance:99.65,units:284,rate:0.35};},providerTest:async()=>{throw Error('Must not test here')}});
  server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base='http://127.0.0.1:'+server.address().port+'/api';
  async function call(path,{token,workspace,method,body}={}){const r=await fetch(base+path,{method:method||(body===undefined?'GET':'POST'),headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(workspace?{'X-Workspace-Id':workspace}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return{status:r.status,body:await r.json()};}
  async function expect(path,args,status=200){const r=await call(path,args);assert.equal(r.status,status,path+': '+JSON.stringify(r.body));return r.body;}
  async function activate(inv){const r=await expect('/activate',{body:{token:inv.inviteToken,password:accountPassword}});return r.token;}
  const p=monthNow();
  await expect('/state',{},401);assert.equal((await expect('/health',{})).mode,'multi');
  await expect('/login',{body:{email:'owner@example.test',password:'wrong-password'}},401);
  const owner=(await expect('/login',{body:{email:'OWNER@example.test',password:ownerPassword,role:'tenant'}})).token;
  const adminState=await expect('/state',{token:owner});assert.equal(adminState.role,'admin');assert.deepEqual(adminState.workspaces,[]);
  const a=await expect('/admin/landlords',{token:owner,body:{organization:'California Holdings',name:'Landlord A',email:'a@example.test',role:'admin'}},201);
  const b=await expect('/admin/landlords',{token:owner,body:{organization:'Other Holdings',name:'Landlord B',email:'b@example.test'}},201);
  assert.notEqual(a.workspaceId,b.workspaceId);assert.equal(a.user.role,'landlord');
  await expect('/admin/landlords',{token:owner,body:{organization:'Duplicate',name:'Duplicate',email:'a@example.test'}},409);
  await expect('/login',{body:{email:'a@example.test',password:accountPassword}},401);
  const renewed=await expect('/admin/landlords/'+a.workspaceId+'/invite',{token:owner,body:{userId:a.user.id}});
  await expect('/activate',{body:{token:a.inviteToken,password:accountPassword}},400);
  const at=await activate(renewed),bt=await activate(b);
  await expect('/activate',{body:{token:renewed.inviteToken,password:accountPassword}},400);
  await expect('/admin/overview',{token:at},403);await expect('/admin/landlords',{token:at,body:{name:'Bad'}},403);
  await expect('/state',{token:at,workspace:b.workspaceId},403);
  assert.equal((await expect('/state',{token:at})).role,'landlord');
  const pa=await expect('/properties',{token:at,body:{name:'California',location:'Sample Location',units:3}},201);
  const pb=await expect('/properties',{token:bt,body:{name:'Other Property',location:'Sample Location',units:1}},201);
  await expect('/properties/'+pb.id+'/billing-schedule',{token:at,method:'PUT',body:{enabled:true}},404);
  await expect('/properties/'+pa.id+'/billing-schedule',{token:at,method:'PUT',body:{enabled:'true'}},400);
  const billingEnabled=await expect('/properties/'+pa.id+'/billing-schedule',{token:at,method:'PUT',body:{enabled:true}});
  assert.deepEqual(billingEnabled,{enabled:true,startMonth:followingMonth()});
  assert.equal((await expect('/state',{token:at})).properties.find(x=>x.id===pa.id).billingSchedule.enabled,true);
  assert.equal((await expect('/state',{token:bt})).properties.find(x=>x.id===pb.id).billingSchedule,undefined);
  await expect('/properties/'+pb.id+'/payment',{token:at,method:'PUT',body:{paybill:'123456',account:'abc',verified:true}},404);
  const t1=await expect('/tenants',{token:at,body:{name:'Tenant One',propertyId:pa.id,unit:'Shop 1',rent:10000,phone:'0700000001',email:'tenant1@example.test'}},201);
  const t2=await expect('/tenants',{token:at,body:{name:'Tenant Two',propertyId:pa.id,unit:'Shop 2',rent:12000,phone:'0700000002'}},201);
  const tb=await expect('/tenants',{token:bt,body:{name:'Other Tenant',propertyId:pb.id,unit:'Unit 1',rent:15000,phone:'0700000003'}},201);
  await expect('/tenants',{token:at,body:{name:'Intruder',propertyId:pb.id,unit:'Unit 2',rent:1000,phone:'0700000010'}},404);
  await expect('/accounts/tenants',{token:at,body:{tenantId:tb.id,email:'intruder@example.test'}},404);
  const i1=await expect('/invoices',{token:at,body:{tenantId:t1.id,month:p}},201);
  const i2=await expect('/invoices',{token:at,body:{tenantId:t2.id,month:p}},201);
  const ib=await expect('/invoices',{token:bt,body:{tenantId:tb.id,month:p}},201);
  await expect('/invoices/'+ib.id+'/water',{token:at,method:'PUT',body:{water:10}},404);
  await expect('/payments/record',{token:at,body:{invoiceId:ib.id,amount:10,reference:'CROSS'}},404);
  await expect('/invoices/'+i1.id+'/water',{token:at,method:'PUT',body:{water:500}});
  await expect('/payments/record',{token:at,body:{invoiceId:i1.id,amount:2000,reference:'PAY-1'}},201);
  await expect('/payments/record',{token:at,body:{invoiceId:i2.id,amount:1000,reference:'PAY-2'}},201);
  await expect('/payments/record',{token:at,body:{invoiceId:i1.id,amount:1000,reference:'PAY-1'}},409);
  // A tenant is scoped even within the same building and even if request IDs are tampered.
  const inv=await expect('/accounts/tenants',{token:at,body:{tenantId:t1.id,email:'tenant1@example.test',role:'admin'}},201);
  const inv2=await expect('/accounts/tenants',{token:at,body:{tenantId:t2.id,email:'tenant2@example.test'}},201);
  assert.equal(inv.user.role,'tenant');
  const tt=await activate(inv),tt2=await activate(inv2);
  const ts=await expect('/state',{token:tt});
  assert.equal(ts.role,'tenant');assert.equal(ts.tenant.id,t1.id);assert.equal(ts.property.payment,null);
  assert.equal(ts.statement.balance,8500);assert.deepEqual(ts.invoices.map(i=>i.id),[i1.id]);assert.equal(ts.payments.length,1);
  assert.doesNotMatch(JSON.stringify(ts),/Tenant Two|Other Tenant|PAY-2|mock-key/);
  await expect('/state',{token:tt,workspace:b.workspaceId},403);
  await expect('/properties/'+pa.id+'/billing-schedule',{token:tt,method:'PUT',body:{enabled:false}},403);
  assert.equal((await expect('/properties/'+pa.id+'/billing-schedule',{token:at,method:'PUT',body:{enabled:false}})).enabled,false);
  await expect('/statements?propertyId='+pb.id,{token:tt},403);
  assert.deepEqual((await expect('/statements',{token:tt})).statements.map(s=>s.tenantId),[t1.id]);
  for(const [path,method,body] of [['/properties','POST',{}],['/tenants','POST',{}],['/payments/record','POST',{invoiceId:i1.id,amount:10}],['/invoices/'+i1.id+'/water','PUT',{water:0}],['/sms/send','POST',{month:p,tenantIds:[t1.id],confirm:true}],['/accounts/tenants','POST',{}],['/accounts/tenants','GET',undefined],['/admin/overview','GET',undefined],['/reset','POST',{}]])await expect(path,{token:tt,method,body},403);
  await expect('/properties/'+pa.id+'/payment',{token:at,method:'PUT',body:{paybill:'123456',account:'CAL-{unit}',verified:true}});
  const updated=await expect('/state',{token:tt});assert.deepEqual(updated.property.payment,{paybill:'123456',account:'CAL-Shop 1'});
  const maintenance=await expect('/maintenance',{token:tt,body:{subject:'Plumbing',description:'Leaking tap',tenantId:t2.id}},201);
  assert.equal(maintenance.tenantId,t1.id);
  assert.equal((await expect('/state',{token:tt2})).maintenance.length,0);
  await expect('/maintenance/'+maintenance.id,{token:bt,method:'PUT',body:{status:'resolved'}},404);
  await expect('/maintenance/'+maintenance.id,{token:tt,method:'PUT',body:{status:'resolved'}},403);
  await expect('/maintenance/'+maintenance.id,{token:at,method:'PUT',body:{status:'resolved'}});
  assert.equal((await expect('/state',{token:tt})).maintenance[0].status,'resolved');
  // Per-workspace live grant, no cross-workspace recipient or status lookup, duplicate protection.
  assert.equal((await expect('/state',{token:at})).sms.mode,'preview');
  await expect('/sms/send',{token:at,body:{month:p,tenantIds:[tb.id],confirm:true}},404);
  const preview=await expect('/sms/send',{token:at,body:{month:p,tenantIds:[t1.id],confirm:true}});
  assert.equal(preview.results[0].status,'preview');
  await expect('/admin/landlords/'+a.workspaceId+'/status',{token:owner,method:'PUT',body:{smsEnabled:true}});
  assert.equal((await expect('/state',{token:at})).sms.mode,'live');
  const send=await expect('/sms/send',{token:at,body:{month:p,tenantIds:[t1.id],confirm:true}});
  assert.equal(send.results[0].status,'accepted');assert.match(allSends.at(-1).text,/California Holdings/);
  const duplicate=await expect('/sms/send',{token:at,body:{month:p,tenantIds:[t1.id],confirm:true}});assert.equal(duplicate.results[0].skipped,true);
  assert.equal(allSends.filter(x=>x.mode==='live').length,1);
  await expect('/sms/history/'+send.results[0].id+'/status',{token:bt,body:{}},404);
  await expect('/sms/history/'+send.results[0].id+'/status',{token:tt,body:{}},403);
  const failedLookup=await expect('/sms/history/'+send.results[0].id+'/status',{token:at,body:{}});
  assert.equal(failedLookup.status,'accepted');assert.match(failedLookup.checkError,/Previous status preserved/);assert.doesNotMatch(JSON.stringify(failedLookup),/mock-key/);
  const stale=await expect('/sms/history/'+send.results[0].id+'/status',{token:at,body:{}});
  assert.equal(stale.status,'accepted');assert.equal(stale.checkError,undefined);
  await expect('/sms/history/'+send.results[0].id+'/status',{token:at,body:{}});
  assert.equal((await expect('/state',{token:tt})).notifications.at(0).status,'delivered');
  const testId=crypto.randomUUID();
  await store.mutate(a.workspaceId,null,'test.fixture',d=>{d.smsLogs.unshift({id:testId,name:'Private test phone',month:p,mode:'test',provider:'hashsms',status:'accepted',providerId:'private-test-id',cost:0.35,units:1,createdAt:new Date().toISOString()})});
  await store.mutate(b.workspaceId,null,'test.fixture',d=>{d.smsLogs.unshift({id:crypto.randomUUID(),name:'Other private tenant',month:p,mode:'live',provider:'hashsms',status:'failed',createdAt:new Date().toISOString()})});
  await expect('/sms/monitor',{token:tt},403);
  await expect('/admin/sms/monitor',{token:at},403);
  await expect('/sms/monitor',{token:at,workspace:b.workspaceId},403);
  await expect('/sms/history/'+testId+'/status',{token:at,body:{}},404);
  const landlordMonitor=await expect('/sms/monitor?mode=all',{token:at});
  assert.equal(landlordMonitor.summary.delivered,1);assert.equal(landlordMonitor.summary.simulations,1);assert.equal(landlordMonitor.wallet.state,'restricted');
  assert.doesNotMatch(JSON.stringify(landlordMonitor),/Private test phone|private-test-id|Other private tenant|99.65|mock-key/);
  assert.equal(walletCalls,0);
  const platformMonitor=await expect('/admin/sms/monitor?mode=all',{token:owner});
  assert.equal(platformMonitor.summary.attempts,3);assert.equal(platformMonitor.summary.delivered,1);assert.equal(platformMonitor.summary.pending,1);assert.equal(platformMonitor.summary.failed,1);
  assert.equal(platformMonitor.wallet.balance,99.65);assert.equal(walletCalls,1);
  assert.ok(platformMonitor.rows.find(l=>l.id===testId).canCheck);
  await expect('/sms/history/'+testId+'/status',{token:owner,workspace:a.workspaceId,body:{}});
  assert.equal(allSends.filter(x=>x.mode==='live').length,1);
  // Confirm both simultaneous payments cannot overpay one invoice.
  const concurrent=await Promise.all([call('/payments/record',{token:at,body:{invoiceId:i1.id,amount:5000,reference:'P-C1'}}),call('/payments/record',{token:at,body:{invoiceId:i1.id,amount:5000,reference:'P-C2'}})]);
  assert.deepEqual(concurrent.map(x=>x.status).sort(),[201,400]);
  const scoped=await expect('/state',{token:owner,workspace:a.workspaceId});assert.equal(scoped.tenants.length,2);assert.doesNotMatch(JSON.stringify(scoped),/Other Tenant/);
  assert.equal((await expect('/state',{token:bt})).tenants.length,1);
  // Numeric house references and bulk billing must exclude retained test records.
  await expect('/properties/'+pa.id+'/payment',{token:at,method:'PUT',body:{paybill:'123456',account:'987654#{houseNumber}',verified:true}},400);
  const houseProperty=await expect('/properties',{token:at,body:{name:'Residential Test Fixture',location:'Sample Location',units:3}},201);
  const house=await expect('/tenants',{token:at,body:{name:'Real Test Fixture',propertyId:houseProperty.id,unit:'House 2',rent:7000,phone:'0700000005'}},201);
  const mockTenant=await expect('/tenants',{token:at,body:{name:'Demo Test Fixture',propertyId:houseProperty.id,unit:'House 9',rent:1000,phone:'0700000006'}},201);
  await store.mutate(a.workspaceId,null,'test.fixture',d=>{d.tenants.find(t=>t.id===mockTenant.id).demo=true;});
  await expect('/properties/'+houseProperty.id+'/payment',{token:at,method:'PUT',body:{paybill:'123456',account:'987654#{houseNumber}',verified:true}});
  assert.equal((await expect('/billing/generate',{token:at,body:{propertyId:houseProperty.id,month:p}})).count,1);
  assert.equal((await expect('/billing/generate',{token:at,body:{propertyId:houseProperty.id,month:p}})).count,0);
  const houseStatements=(await expect('/statements?propertyId='+houseProperty.id+'&month='+p,{token:at})).statements;
  const sh=houseStatements.find(x=>x.tenantId===house.id),sd=houseStatements.find(x=>x.tenantId===mockTenant.id);
  assert.ok(sh.invoiceId);assert.match(sh.text,/Account: 987654#2/);assert.equal(sh.balance,7000);
  assert.equal(sd.invoiceId,null);assert.equal(sd.verifiedPayment,false);assert.doesNotMatch(sd.text,/987654/);
  await expect('/sms/send',{token:at,body:{month:p,tenantIds:[mockTenant.id],confirm:true}},409);
  await expect('/accounts/tenants/'+inv.user.id+'/status',{token:bt,method:'PUT',body:{enabled:false}},404);
  await expect('/accounts/tenants/'+inv.user.id+'/status',{token:at,method:'PUT',body:{enabled:false}});
  await expect('/state',{token:tt},401);
  await expect('/admin/landlords/'+a.workspaceId+'/status',{token:owner,method:'PUT',body:{active:false}});
  await expect('/state',{token:at},401);await expect('/state',{token:tt2},401);
  await expect('/login',{body:{email:'a@example.test',password:accountPassword}},401);
  await expect('/admin/landlords/'+a.workspaceId+'/status',{token:owner,method:'PUT',body:{active:true}});
  const at2=(await expect('/login',{body:{email:'a@example.test',password:accountPassword}})).token;
  await expect('/state',{token:at2});await expect('/logout',{token:at2,body:{}});await expect('/state',{token:at2},401);
  const overview=await expect('/admin/overview',{token:owner});assert.equal(overview.workspaces.length,2);assert.ok(overview.audit.some(a=>a.action==='payment.record'));
  const privateFields=(await db.query("SELECT password_hash,invite_hash FROM rentflow_users WHERE email='a@example.test'")).rows[0];
  assert.match(privateFields.password_hash,/^scrypt\$/);assert.equal(privateFields.invite_hash,null);
 }finally{if(server)await new Promise(r=>server.close(r));await close();}
});

test('startup migration preserves private ledger, prevents accidental empty cutover and never reimports',async()=>{
 const {db,close}=await database();
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
 const {bootstrapLegacy}=await import('../import-legacy.js');
 const {emptyLedger}=await import('../store.js');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rf-import-'));
 const file=path.join(dir,'workspace.json');
 const original={...emptyLedger(),properties:[{id:'p',name:'California',schedule:{enabled:true,day:1}}],tenants:[{id:'t',name:'Synthetic Tenant',unit:'Shop 1',propertyId:'p',rent:10000,phone:'0700000000'}],invoices:[{id:'i',tenantId:'t',month:'2026-12',amount:10000,paid:2000}],payments:[{id:'r',invoiceId:'i',amount:2000}],smsLogs:[{id:'s',tenantId:'t',status:'accepted'}]};
 const env={ADMIN_EMAIL:'owner@example.test',ADMIN_PASSWORD:ownerPassword,RENTFLOW_IMPORT_EXISTING:'true',RENTFLOW_INITIAL_LANDLORD_EMAIL:'landlord@example.test',DATA_FILE:file};
 try{
  await migrate(db);const store=new Store(db);await store.bootstrap(env);
  await assert.rejects(bootstrapLegacy(store,env),/missing or unreadable/);
  assert.equal((await store.overview()).length,0);
  await fs.writeFile(file,JSON.stringify(original));
  await assert.rejects(bootstrapLegacy(store,{...env,RENTFLOW_INITIAL_LANDLORD_EMAIL:env.ADMIN_EMAIL}),/distinct/);
  const imported=await bootstrapLegacy(store,env);assert.equal(imported.counts.tenants,1);
  const w=await store.workspace(imported.workspaceId);assert.equal(w.sms_enabled,false);assert.equal(w.ledger.properties[0].schedule.enabled,false);assert.deepEqual(w.ledger.payments,original.payments);
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),original);
  const u=await store.userByEmail(env.RENTFLOW_INITIAL_LANDLORD_EMAIL);assert.equal(u.workspace_id,w.id);assert.equal(u.status,'invited');
  await fs.unlink(file);
  assert.deepEqual(await bootstrapLegacy(store,env),{workspaceId:w.id,alreadyImported:true});
  assert.equal((await store.overview()).length,1);
 }finally{await close();await fs.rm(dir,{recursive:true,force:true});}
});
