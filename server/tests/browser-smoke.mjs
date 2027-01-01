import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {monthNow} from '../billing.js';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {migrate,Store} from '../store.js';
import {createApp} from '../multi-app.js';
const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const engine=new PGlite();await engine.waitReady;
let tail=Promise.resolve();
async function connect(){const previous=tail;let release;tail=new Promise(r=>release=r);await previous;return {query:(sql,params)=>engine.query(sql,params),release};}
const db={connect,query:async(sql,params)=>{const c=await connect();try{return await c.query(sql,params);}finally{c.release();}}};
const env={ADMIN_EMAIL:'owner@example.test',ADMIN_PASSWORD:'test-owner-password-only',SMS_MODE:'preview',SMS_SCHEDULE_ENABLED:'false',HASHSMS_API_KEY:'mock-only'};
await migrate(db);const store=new Store(db);await store.bootstrap(env);
let deliveryChecks=0;
const {app}=createApp(store,{env,providerStatus:async()=>{deliveryChecks++;return {status:'delivered',providerStatus:'delivered'};},providerBalance:async()=>({kind:'kes',balance:99.65,units:284,rate:0.35}),providerSend:async()=>{throw Error('No send in browser test')},providerTest:async()=>{throw Error('No send in browser test')}});app.use(express.static(fileURLToPath(new URL('../../client/dist',import.meta.url))));
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
let browser;
try{browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
const errors=[];
async function open(width=1366,height=900){const context=await browser.newContext({viewport:{width,height}});const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));return {page,context};}
async function fill(page,label,value){await page.getByLabel(label,{exact:true}).fill(value)}
 const {page:a}=await open();await a.goto(base);
 await fill(a,'Email address','owner@example.test');await fill(a,'Password','test-owner-password-only');await a.getByRole('button',{name:'Sign in',exact:true}).click();
 await a.getByRole('heading',{name:'Welcome, System'}).waitFor();await a.getByRole('button',{name:'Register landlord'}).click();
 await fill(a,'Business / workspace name','California Test');await fill(a,'Landlord name','Landlord Test');await fill(a,'Email address','landlord@example.test');await a.getByRole('button',{name:'Create invitation'}).click();
 const landlordLink=await a.getByLabel('Activation link').inputValue();assert.match(landlordLink,/#invite=/);
 const {page:l}=await open();await l.goto(landlordLink);await fill(l,'Create password','test-landlord-password');await fill(l,'Confirm password','test-landlord-password');await l.getByRole('button',{name:'Activate account'}).click();
 await l.getByRole('heading',{name:'Welcome, Landlord'}).waitFor();await l.getByRole('button',{name:'Add property'}).click();
 await fill(l,'Property name','California');await fill(l,'Location','Test location');await l.getByLabel('Property type',{exact:true}).selectOption('Mixed-use');await fill(l,'Number of units','3');await l.getByRole('button',{name:'Save property'}).click();await l.getByRole('heading',{name:'Add new property'}).waitFor({state:'hidden'});
 await l.getByRole('button',{name:'Tenants',exact:true}).click();await l.getByRole('button',{name:/add tenant|register tenant/i}).click();
 await fill(l,'Full name','Tenant Test');await fill(l,'Phone number','0700000001');await fill(l,'Email address','tenant@example.test');await l.getByLabel('Property',{exact:true}).selectOption({label:'California'});await fill(l,'Unit reference','Shop 1');await fill(l,'Monthly rent (KES)','10000');await l.getByRole('button',{name:'Save tenant'}).click();await l.getByRole('heading',{name:'Register tenant'}).waitFor({state:'hidden'});
 await l.getByRole('button',{name:'Tenant accounts',exact:true}).click();await l.getByLabel('Tenant',{exact:true}).selectOption({label:'Tenant Test · Shop 1'});await l.getByRole('button',{name:'Create invitation'}).click();
 const tenantLink=await l.getByLabel('Activation link').inputValue();
 const {page:t}=await open(390,844);await t.goto(tenantLink);await fill(t,'Create password','test-tenant-password');await fill(t,'Confirm password','test-tenant-password');await t.getByRole('button',{name:'Activate account'}).click();
 await t.getByRole('heading',{name:'Hello, Tenant'}).waitFor();assert.equal(await t.getByText('Payment instructions',{exact:true}).count(),1);
 await t.getByRole('button',{name:'Open menu'}).click();await t.getByRole('button',{name:'Maintenance',exact:true}).click();await fill(t,'Subject','Leaking tap');await fill(t,'Description','Please check the kitchen tap.');await t.getByRole('button',{name:'Submit request'}).click();await t.getByText('Leaking tap',{exact:true}).waitFor();
 await l.getByRole('button',{name:'Maintenance',exact:true}).click();await l.getByText('Leaking tap',{exact:true}).waitFor();await l.getByLabel('Request status').selectOption('resolved');await l.getByText('resolved',{exact:true}).waitFor();
 await t.getByRole('button',{name:'Refresh'}).click();await t.getByText('resolved',{exact:true}).waitFor();
 // Seed synthetic history (no provider calls) and verify both monitoring views.
 const workspace=(await store.overview())[0];
 await store.mutate(workspace.id,null,'test.fixture',d=>{
  const tenant=d.tenants[0],month=monthNow();
  d.smsLogs.push({id:crypto.randomUUID(),name:'Admin test phone',month,mode:'test',provider:'hashsms',status:'accepted',providerId:'mock-test-reference',cost:0.35,units:1,createdAt:new Date().toISOString()});
  d.smsLogs.push({id:crypto.randomUUID(),tenantId:tenant.id,name:tenant.name,month,mode:'live',provider:'hashsms',status:'delivered',providerId:'mock-live-reference',cost:0.7,units:2,createdAt:new Date().toISOString()});
 });
 await a.getByRole('button',{name:'SMS monitoring',exact:true}).click();
 await a.getByRole('heading',{name:'HashSMS wallet'}).waitFor();
 await a.getByText('KSh 99.65',{exact:true}).waitFor();
 await a.getByText('Admin test phone',{exact:true}).waitFor();
 await a.getByRole('button',{name:'Check visible pending (1)',exact:true}).click();
 await a.getByRole('status').filter({hasText:'1 delivery check completed'}).waitFor();
 await a.getByRole('row').filter({hasText:'Admin test phone'}).getByText('Delivered',{exact:true}).waitFor();
 assert.equal(deliveryChecks,1);
 await a.getByLabel('Message type',{exact:true}).selectOption('test');
 await a.getByText('1 record',{exact:true}).waitFor();
 assert.equal(await a.getByText('Tenant Test',{exact:true}).count(),0);
 await l.getByRole('button',{name:'SMS monitoring',exact:true}).click();
 await l.getByRole('heading',{name:'Message history'}).waitFor();
 await l.getByText('Tenant Test',{exact:true}).waitFor();
 assert.equal(await l.getByText('Admin test phone',{exact:true}).count(),0);
 assert.equal(await l.getByRole('heading',{name:'HashSMS wallet'}).count(),0);
 const {page:am}=await open(390,844);await am.goto(base);
 await fill(am,'Email address','owner@example.test');await fill(am,'Password','test-owner-password-only');
 await am.getByRole('button',{name:'Sign in',exact:true}).click();
 await am.getByRole('heading',{name:'Welcome, System'}).waitFor();
 await am.getByRole('button',{name:'Open menu'}).click();
 await am.getByRole('button',{name:'SMS monitoring',exact:true}).click();
 await am.getByRole('heading',{name:'HashSMS wallet'}).waitFor();
 assert.ok(await am.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'monitor must not cause horizontal page overflow at mobile width');
 assert.equal(await t.getByRole('button',{name:'SMS monitoring',exact:true}).count(),0);

 assert.deepEqual(errors,[]);console.log('Browser smoke: administrator, landlord, tenant and desktop/mobile SMS monitoring passed; no runtime errors or extra sends.');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));await engine.close();}
