import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {migrate,Store,emptyLedger} from '../store.js';
import {followingMonth,billingDue,billingSchedule,runAutomaticBilling} from '../auto-billing.js';
import {createInvoice,billedInvoice,statement} from '../billing.js';

test('automatic billing begins in the next Nairobi month and pause/resume never backfills',()=>{
 const date=new Date('2027-01-31T21:00:00Z'); // 1 February locally
 assert.equal(followingMonth(date),'2027-03');
 assert.equal(followingMonth(new Date('2027-12-01T00:00:00Z')),'2028-01');
 const property={billingSchedule:billingSchedule({},true,date)};
 assert.equal(property.billingSchedule.startMonth,'2027-03');
 assert.equal(billingDue(property,'2027-02'),false);
 assert.equal(billingDue(property,'2027-03'),true);
 property.billingSchedule.lastGeneratedMonth='2027-03';
 assert.equal(billingDue(property,'2027-03'),false);
 assert.equal(billingDue(property,'2027-04'),true);
 property.billingSchedule=billingSchedule(property,false,date);
 assert.equal(billingDue(property,'2027-04'),false);
 property.billingSchedule=billingSchedule(property,true,new Date('2027-04-10T00:00:00Z'));
 assert.equal(property.billingSchedule.startMonth,'2027-05');
 assert.equal(billingDue(property,'2027-04'),false);
 assert.equal(billingDue({billingSchedule:{enabled:true}},'2027-04'),false);
});

test('monthly billing is transactional, isolated, idempotent and independent of SMS',async()=>{
 const engine=new PGlite();await engine.waitReady;
 let tail=Promise.resolve();
 async function connect(){const previous=tail;let release;tail=new Promise(r=>release=r);await previous;return {query:(sql,params)=>engine.query(sql,params),release};}
 const db={connect,query:async(sql,params)=>{const c=await connect();try{return await c.query(sql,params);}finally{c.release();}}};
 try{
  await migrate(db);const store=new Store(db);
  const property={id:'p',name:'California',billingSchedule:{enabled:true,startMonth:'2027-02'}};
  const other={id:'other',name:'Other property',billingSchedule:{enabled:false,startMonth:'2027-02'}};
  const tenants=[{id:'a',name:'A',unit:'House 1',propertyId:'p',rent:7000},{id:'b',name:'B',unit:'House 2',propertyId:'p',rent:6000},{id:'demo',name:'Demo',unit:'House 3',propertyId:'p',rent:1000,demo:true},{id:'other',name:'Other',unit:'House 1',propertyId:'other',rent:2000}];
  const d={...emptyLedger(),properties:[property,other],tenants};
  const january=createInvoice(d,tenants[0],'2027-01');january.paid=2000;
  const manual=createInvoice(d,tenants[1],'2027-02',{water:500});manual.paid=1000;
  const workspaceId=randomUUID(),suspendedId=randomUUID(),disabledId=randomUUID();
  for(const [id,active,ledger] of [[workspaceId,true,d],[suspendedId,false,d],[disabledId,true,{...d,properties:[{...property,billingSchedule:{enabled:false}},other]}]]){
   await db.query('INSERT INTO rentflow_workspaces (id,name,active,sms_enabled,ledger) VALUES ($1,$2,$3,false,$4)',[id,'Synthetic test',active,JSON.stringify(ledger)]);
  }
  assert.deepEqual(await runAutomaticBilling(store,new Date('2027-01-31T20:59:59Z')),[]);
  const date=new Date('2027-01-31T21:00:00Z');
  const concurrent=await Promise.all([runAutomaticBilling(store,date),runAutomaticBilling(store,date)]);
  assert.equal(concurrent.flat().length,1);assert.equal(concurrent.flat()[0].count,1);
  let w=await store.workspace(workspaceId);
  assert.equal(w.sms_enabled,false);assert.equal(w.ledger.smsLogs.length,0);
  assert.equal(w.ledger.invoices.length,3);
  assert.deepEqual(billedInvoice(w.ledger,tenants[1],'2027-02'),manual);
  const invoice=billedInvoice(w.ledger,tenants[0],'2027-02');
  assert.deepEqual([invoice.rent,invoice.water,invoice.amount,invoice.paid,invoice.due],[7000,0,7000,0,'2027-02-05']);
  const s=statement(w.ledger,tenants[0],'2027-02');assert.equal(s.arrears,5000);assert.equal(s.balance,12000);
  for(const t of tenants.slice(2))assert.equal(billedInvoice(w.ledger,t,'2027-02'),undefined);
  assert.equal(w.ledger.properties[0].billingSchedule.lastGeneratedMonth,'2027-02');
  assert.equal(w.ledger.properties[0].billingSchedule.lastGeneratedCount,1);
  assert.equal((await store.workspace(suspendedId)).ledger.invoices.length,2);
  assert.equal((await store.workspace(disabledId)).ledger.invoices.length,2);
  assert.deepEqual(await runAutomaticBilling(store,new Date('2027-02-12T10:00:00Z')),[]);
  // A complete missed month is not charged retroactively; resume current period only.
  const later=await runAutomaticBilling(store,new Date('2027-04-08T10:00:00Z'));
  assert.equal(later[0].count,2);
  w=await store.workspace(workspaceId);assert.equal(w.ledger.invoices.length,5);
  assert.equal(billedInvoice(w.ledger,tenants[0],'2027-03'),undefined);
  assert.equal(w.ledger.smsLogs.length,0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM rentflow_audit WHERE action='billing.automatic.generate'")).rows[0].n,2);
 }finally{await engine.close();}
});
