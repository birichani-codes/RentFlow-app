import test from 'node:test';
import assert from 'node:assert/strict';
import {period,monthNow,kenyaPhone,statement,paymentAccount,createInvoice,importTenants,sendViaAT,smsConfig} from '../billing.js';
const tenant={id:'t',name:'Sample Tenant',unit:'Shop A',phone:'0700000000',rent:10000,propertyId:'p',demo:false};
const property={id:'p',name:'California',payment:{paybill:'DEMO',account:'CAL-{unit}',verified:false}};
const fixture=()=>({properties:[structuredClone(property)],tenants:[structuredClone(tenant)],invoices:[]});
test('month and Kenyan phone normalization',()=>{assert.equal(period('October 2026'),'2026-10');assert.equal(period('2026-13'),null);assert.equal(monthNow(new Date('2026-12-31T22:00:00Z')),'2027-01');assert.equal(kenyaPhone('0700 000 000'),'+254700000000');assert.equal(kenyaPhone('012345'),null);});
test('arrears, water, payment and month-specific rent are calculated once',()=>{const d=fixture();const old=createInvoice(d,tenant,'2026-11',{rent:9000,water:100});old.paid=4000;const current=createInvoice(d,tenant,'2026-12',{rent:10000,water:500});current.paid=2000;createInvoice(d,tenant,'2027-01');const s=statement(d,tenant,'2026-12');assert.deepEqual([s.arrears,s.rent,s.water,s.paid,s.balance],[5100,10000,500,2000,13600]);assert.match(s.text,/Hello Sample Tenant/);assert.match(s.text,/December 2026/);assert.match(s.text,/Do not pay/);assert.throws(()=>createInvoice(d,tenant,'2026-12'),/already exists/);});
test('payment instructions are property-specific and account template is resolved',()=>{const d=fixture();d.properties[0].payment={paybill:'123456',account:'CAL-{unit}',verified:true};createInvoice(d,tenant,'2026-12');const s=statement(d,tenant,'2026-12');assert.equal(s.verifiedPayment,true);assert.match(s.text,/Paybill: 123456, Account: CAL-Shop A/);const other={...tenant,propertyId:'different'};d.properties.push({id:'different',name:'Other'});assert.equal(statement(d,other,'2026-12').verifiedPayment,false);});
test('private import is idempotent and validates conflicting units',()=>{const d=fixture();const input={property:{name:'California'},tenants:[{name:'Test',unit:'House 90',rent:15000,phone:'0700000001'}]};assert.equal(importTenants(d,input).added,1);assert.equal(importTenants(d,input).added,0);assert.throws(()=>importTenants(d,{...input,tenants:[{...input.tenants[0],rent:1}]}),/different/);});
test('preview never calls provider, live refuses placeholder or demo',async()=>{const d=fixture();const s=statement(d,tenant,'2026-12');assert.equal((await sendViaAT(s,{},()=>{throw Error('network')})).status,'preview');await assert.rejects(sendViaAT(s,{SMS_MODE:'live',AT_API_KEY:'dummy',AT_USERNAME:'dummy',AT_SENDER_ID:'IMARA',SMS_LIVE_ENABLED:'true'},()=>{throw Error('network')}),/requires real tenant/);});
test('sandbox routes a neutral test message to simulator, not actual tenant',async()=>{const d=fixture();const s=statement(d,tenant,'2026-12');const result=await sendViaAT(s,{SMS_MODE:'sandbox',AT_API_KEY:'dummy',AT_SANDBOX_TEST_PHONE:'0700000009'},async(url,opt)=>{assert.match(url,/sandbox/);assert.equal(opt.body.get('to'),'+254700000009');assert.doesNotMatch(opt.body.get('message'),/Sample Tenant/);return {ok:true,json:async()=>({SMSMessageData:{Recipients:[{statusCode:101,messageId:'test'}]}})};});assert.equal(result.status,'sandbox-accepted');});
test('live provider request uses normalized phone, sender and verified statement',async()=>{const d=fixture();d.properties[0].payment={paybill:'123456',account:'CAL-{unit}',verified:true};createInvoice(d,tenant,'2026-12');const s=statement(d,tenant,'2026-12');const result=await sendViaAT(s,{SMS_MODE:'live',AT_API_KEY:'dummy',AT_USERNAME:'dummy',AT_SENDER_ID:'IMARA',SMS_LIVE_ENABLED:'true'},async(url,opt)=>{assert.equal(url,'https://api.africastalking.com/version1/messaging');assert.equal(opt.body.get('to'),'+254700000000');assert.equal(opt.body.get('from'),'IMARA');assert.match(opt.body.get('message'),/Current rent: KSh 10,000/);return {ok:true,json:async()=>({SMSMessageData:{Recipients:[{statusCode:101,messageId:'mock-id'}]}})};});assert.equal(result.status,'accepted');});

test('numeric house references resolve, preserve labels and fail closed for invalid or test units',()=>{
 const d=fixture();d.properties[0].payment={paybill:'123456',account:'987654#{houseNumber}',verified:true};
 for(const [unit,suffix] of [['House 1','1'],['House 9','9'],['House 10','10'],['3','3']]){
  const t={...tenant,unit};const s=statement(d,t,'2027-01');
  assert.equal(paymentAccount(t,d.properties[0]),'987654#'+suffix);
  assert.equal(s.verifiedPayment,true);assert.ok(s.text.includes('Account: 987654#'+suffix));
  assert.equal(s.unit,unit);assert.equal(s.arrears,0);assert.equal(s.water,0);
 }
 const unresolved=statement(d,{...tenant,unit:'Shop 1'},'2027-01');
 assert.equal(unresolved.verifiedPayment,false);assert.doesNotMatch(unresolved.text,/987654|123456|\{houseNumber\}/);
 const demo=statement(d,{...tenant,unit:'House 9',demo:true},'2027-01');
 assert.equal(demo.verifiedPayment,false);assert.match(demo.text,/Test account: no payment is required/);assert.doesNotMatch(demo.text,/987654|123456/);
 assert.equal(paymentAccount(tenant,{payment:{account:'CAL-{unknown}'}}),'');
});
