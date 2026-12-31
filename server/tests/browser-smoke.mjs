import assert from 'node:assert/strict';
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
const env={ADMIN_EMAIL:'owner@example.test',ADMIN_PASSWORD:'test-owner-password-only',SMS_MODE:'preview',SMS_SCHEDULE_ENABLED:'false'};
await migrate(db);const store=new Store(db);await store.bootstrap(env);
const {app}=createApp(store,{env});app.use(express.static(fileURLToPath(new URL('../../client/dist',import.meta.url))));
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
let browser;
try{browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
const errors=[];
async function open(width=1366,height=900){const context=await browser.newContext({viewport:{width,height}});const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));return {page,context};}
async function fill(page,label,value){await page.getByLabel(label,{exact:true}).fill(value)}
 const {page:a}=await open();await a.goto(base);
 await fill(a,'Email address','owner@example.test');await fill(a,'Password','test-owner-password-only');await a.getByRole('button',{name:'Sign in',exact:true}).click();
 await a.getByRole('heading',{name:'Welcome, System'}).waitFor();await a.getByRole('button',{name:'Register landlord'}).click();
 await fill(a,'Business / workspace name','California Test');await fill(a,'Landlord name','Landlord Test');await fill(a,'Email address','landlord@example.test');await a.getByRole('button',{name:'Create invitation'}).click();
 const landlordLink=await a.getByLabel('Activation link').inputValue();assert.match(landlordLink,/#invite=/);
 const {page:l}=await open();await l.goto(landlordLink);await fill(l,'Create password','test-landlord-password');await fill(l,'Confirm password','test-landlord-password');await l.getByRole('button',{name:'Activate account'}).click();
 await l.getByRole('heading',{name:'Welcome, Landlord'}).waitFor();await l.getByRole('button',{name:'Add property'}).click();
 await fill(l,'Property name','California');await fill(l,'Location','Test location');await l.getByLabel('Property type',{exact:true}).selectOption('Mixed-use');await fill(l,'Number of units','3');await l.getByRole('button',{name:'Save property'}).click();
 await l.getByRole('button',{name:'Tenants',exact:true}).click();await l.getByRole('button',{name:/add tenant|register tenant/i}).click();
 await fill(l,'Full name','Tenant Test');await fill(l,'Phone number','0700000001');await fill(l,'Email address','tenant@example.test');await l.getByLabel('Property',{exact:true}).selectOption({label:'California'});await fill(l,'Unit reference','Shop 1');await fill(l,'Monthly rent (KES)','10000');await l.getByRole('button',{name:'Save tenant'}).click();
 await l.getByRole('button',{name:'Tenant accounts',exact:true}).click();await l.getByLabel('Tenant',{exact:true}).selectOption({label:'Tenant Test · Shop 1'});await l.getByRole('button',{name:'Create invitation'}).click();
 const tenantLink=await l.getByLabel('Activation link').inputValue();
 const {page:t}=await open(390,844);await t.goto(tenantLink);await fill(t,'Create password','test-tenant-password');await fill(t,'Confirm password','test-tenant-password');await t.getByRole('button',{name:'Activate account'}).click();
 await t.getByRole('heading',{name:'Hello, Tenant'}).waitFor();assert.equal(await t.getByText('Payment instructions',{exact:true}).count(),1);
 await t.getByRole('button',{name:'Open menu'}).click();await t.getByRole('button',{name:'Maintenance',exact:true}).click();await fill(t,'Subject','Leaking tap');await fill(t,'Description','Please check the kitchen tap.');await t.getByRole('button',{name:'Submit request'}).click();await t.getByText('Leaking tap',{exact:true}).waitFor();
 await l.getByRole('button',{name:'Maintenance',exact:true}).click();await l.getByText('Leaking tap',{exact:true}).waitFor();await l.getByLabel('Request status').selectOption('resolved');
 await t.getByRole('button',{name:'Refresh'}).click();await t.getByText('resolved',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('Browser smoke: administrator, landlord and mobile tenant dashboards passed; no runtime errors.');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));await engine.close();}
