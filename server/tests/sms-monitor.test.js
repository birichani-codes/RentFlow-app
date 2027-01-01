import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSmsMonitor,applyDeliveryCheck,readWallet,canCheckDelivery} from '../sms-monitor.js';

const record=(id,fields={})=>({id,name:'Sample '+id,month:'2027-01',mode:'live',provider:'hashsms',providerId:'provider-'+id,status:'accepted',createdAt:'2027-01-01T00:00:00Z',...fields});
const workspace=(id,logs)=>({id,name:'Workspace '+id,ledger:{smsLogs:logs,tenants:[],properties:[]}});
test('monitor totals distinguish delivered, pending, failed, unknown, tests and simulations; cost unknown is not zero',()=>{
 const a=workspace('a',[
  record('one',{status:'delivered',cost:0.7,units:2}),
  record('two',{status:'accepted',cost:0.35,units:1}),
  record('three',{status:'failed-delivery',cost:0.35,units:1,refunded:true}),
  record('four',{status:'unknown'}),
  record('five',{mode:'preview',status:'preview',cost:0}),
  record('six',{mode:'sandbox',status:'sandbox-accepted'}),
  record('seven',{mode:'test',status:'accepted',cost:0.35,units:1}),
  record('old',{month:'2026-12',cost:0.35,units:1})
 ]);
 const b=workspace('b',[record('other',{status:'rejected',cost:0})]);
 const admin=buildSmsMonitor([a,b],{administrator:true,query:{month:'2027-01',mode:'all',workspace:'a'}});
 assert.deepEqual(admin.summary,{attempts:5,delivered:1,pending:2,failed:1,unknown:1,knownCost:1.75,units:5,unknownCost:1,refunded:1,simulations:2});
 assert.equal(admin.rows.length,7);assert.equal(admin.workspaces.length,2);
 assert.equal(admin.rows.find(l=>l.id==='five').canCheck,false);
 const landlord=buildSmsMonitor([a],{query:{month:'2027-01',mode:'all',status:'pending',workspace:'b'}});
 assert.equal(landlord.summary.attempts,4);assert.equal(landlord.summary.pending,1);assert.equal(landlord.summary.knownCost,1.4);
 assert.deepEqual(landlord.rows.map(l=>l.id),['two']);assert.deepEqual(landlord.workspaces,[]);
 assert.doesNotMatch(JSON.stringify(landlord),/Sample seven|provider-seven|Workspace b/);
});
test('monitor paginates only after filtering and totals remain full-period',()=>{
 const many=Array.from({length:60},(_,i)=>record(String(i),{cost:0.35}));
 const result=buildSmsMonitor([workspace('a',many)],{administrator:true,query:{page:'3'}});
 assert.equal(result.total,60);assert.equal(result.pages,3);assert.equal(result.rows.length,10);assert.equal(result.summary.knownCost,21);
 assert.equal(buildSmsMonitor([workspace('a',many)],{query:{page:'9999'}}).page,3);
 assert.equal(buildSmsMonitor([workspace('a',many)],{query:{month:'invalid'}}).total,0);
});
test('delivery lookup failure preserves pending and retry does not regress or overwrite a final state',()=>{
 const log=record('pending');
 assert.equal(canCheckDelivery(log),true);
 applyDeliveryCheck(log,null,'2027-01-01T01:00:00Z');
 assert.equal(log.status,'accepted');assert.match(log.checkError,/Previous status preserved/);assert.equal(log.deliveryAt,undefined);
 applyDeliveryCheck(log,{status:'submitted',providerStatus:'queued'},'2027-01-01T01:01:00Z');
 assert.equal(log.status,'accepted');assert.equal(log.checkError,undefined);
 applyDeliveryCheck(log,{status:'delivered',providerStatus:'delivered'},'2027-01-01T01:02:00Z');
 assert.equal(log.status,'delivered');assert.equal(log.lastCheckedAt,'2027-01-01T01:02:00Z');assert.equal(log.deliveryAt,log.lastCheckedAt);assert.equal(canCheckDelivery(log),false);
 applyDeliveryCheck(log,{status:'failed-delivery',providerStatus:'failed'});
 assert.equal(log.status,'delivered');
});
test('wallet failures expose no credentials and do not turn unknown into zero',async()=>{
 assert.deepEqual(await readWallet({}),{state:'not-configured'});
 const result=await readWallet({HASHSMS_API_KEY:'sensitive-secret'},async()=>{throw Error('sensitive-secret')});
 assert.equal(result.state,'unavailable');assert.doesNotMatch(JSON.stringify(result),/sensitive-secret|"balance"/);
});
