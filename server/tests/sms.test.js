import test from 'node:test';
import assert from 'node:assert/strict';
import {smsConfig} from '../billing.js';
import {sendSms,sendHashTest,hashStatus} from '../sms.js';

const hashEnv={SMS_PROVIDER:'hashsms',SMS_MODE:'live',SMS_LIVE_ENABLED:'true',HASHSMS_API_KEY:'mock-only'};
const tenant={demo:false,verifiedPayment:true,invoiceId:'invoice-test',phone:'+254700000000',text:'Hello Sample Tenant, rent statement. Paybill: confirmed.'};
const response=(data,status=201)=>({ok:status>=200&&status<300,status,json:async()=>data});
const success={success:true,id:'hash-test-id',status:'sent',units:2,cost:0.7};
const never=()=>{throw Error('Network must not be called');};
test('provider selection is safe and existing Africa’s Talking sandbox remains available',()=>{
 assert.equal(smsConfig({}).provider,'africastalking');
 assert.equal(smsConfig({}).mode,'preview');
 assert.equal(smsConfig({SMS_PROVIDER:'hashsms',SMS_MODE:'sandbox',HASHSMS_API_KEY:'mock'}).ready,false);
 assert.equal(smsConfig({...hashEnv,SMS_LIVE_ENABLED:'false'}).ready,false);
 assert.equal(smsConfig({...hashEnv,SMS_MODE:'typo'}).ready,false);
 assert.equal(smsConfig({...hashEnv,SMS_PROVIDER:'typo'}).ready,false);
 assert.equal(smsConfig({SMS_MODE:'sandbox',AT_API_KEY:'mock',AT_SANDBOX_TEST_PHONE:'0700000000'}).ready,true);
 assert.equal(smsConfig({SMS_MODE:'sandbox',AT_API_KEY:'mock',AT_USERNAME:'mock',AT_SENDER_ID:'x',SMS_LIVE_ENABLED:'true'}).ready,false);
 assert.doesNotMatch(JSON.stringify(smsConfig(hashEnv)),/mock-only/);
});
test('preview and live safety rules never dispatch protected records',async()=>{
 assert.equal((await sendSms(tenant,{SMS_PROVIDER:'hashsms',SMS_MODE:'preview'},never)).status,'preview');
 for(const record of [{...tenant,demo:true},{...tenant,verifiedPayment:false},{...tenant,invoiceId:null},{...tenant,phone:'123'}])await assert.rejects(sendSms(record,hashEnv,never),/requires real tenant/);
 await assert.rejects(sendSms(tenant,{...hashEnv,SMS_LIVE_ENABLED:'false'},never),/not configured/);
});
test('HashSMS uses secure bearer JSON, normalized number and the default sender without leaking key',async()=>{
 const result=await sendSms(tenant,hashEnv,async(url,opt)=>{
  assert.equal(url,'https://api.hashback.co.ke/sms/send');
  assert.equal(opt.method,'POST');
  assert.equal(opt.headers.Authorization,'Bearer mock-only');
  assert.deepEqual(JSON.parse(opt.body),{to:tenant.phone,message:tenant.text});
  return response(success);
 });
 assert.deepEqual(result,{providerId:'hash-test-id',status:'accepted',cost:0.7,units:2});
});
test('approved custom sender and provider queued state',async()=>{
 assert.equal((await sendSms(tenant,{...hashEnv,HASHSMS_SENDER_ID:'IMARA'},async(_,opt)=>{
  assert.equal(JSON.parse(opt.body).sender_id,'IMARA');
  return response({...success,status:'queued'});
 })).status,'submitted');
});
test('HashSMS test only sends a neutral message to the configured phone, never tenant data',async()=>{
 const env={...hashEnv,SMS_MODE:'test',HASHSMS_TEST_PHONE:'0700000009'};
 await assert.rejects(sendSms(tenant,env,never),/disabled in test/);
 await assert.rejects(sendHashTest({...env,HASHSMS_TEST_PHONE:'invalid'},never),/not configured/);
 await assert.rejects(sendHashTest(hashEnv,never),/not configured/);
 const result=await sendHashTest(env,async(_,opt)=>{
  const body=JSON.parse(opt.body);assert.equal(body.to,'+254700000009');
  assert.match(body.message,/connection test/);assert.doesNotMatch(body.message,/Sample Tenant|Paybill:/);
  return response(success);
 });assert.equal(result.status,'accepted');
});
test('provider errors distinguish confirmed rejection from an ambiguous send',async()=>{
 await assert.rejects(sendSms(tenant,hashEnv,async()=>response({error:{code:'INSUFFICIENT_FUNDS'}},402)),e=>e.definitive===true&&/insufficient/.test(e.message));
 await assert.rejects(sendSms(tenant,hashEnv,async()=>response({},500)),e=>!e.definitive);
 await assert.rejects(sendSms(tenant,hashEnv,async()=>response({success:true,status:'sent'})),e=>!e.definitive);
 await assert.rejects(sendSms(tenant,hashEnv,async()=>{throw Error('mock-only')}),e=>!e.definitive&&!e.message.includes('mock-only'));
});
test('delivery refresh uses persisted provider ID and maps final status without guessing',async()=>{
 const status=await hashStatus('hash-test-id',hashEnv,async(url,opt)=>{
  assert.equal(url,'https://api.hashback.co.ke/sms/status?id=hash-test-id');
  assert.equal(opt.method,'GET');assert.equal(opt.headers.Authorization,'Bearer mock-only');
  return response({success:true,id:'hash-test-id',status:'delivered'},200);
 });assert.equal(status,'delivered');
 await assert.rejects(hashStatus('hash-test-id',hashEnv,async()=>response({success:true,id:'different',status:'delivered'})),/not confirm/);
});

test('HashSMS wrapped delivery response preserves exact message identity and final states',async()=>{
 const {hashDelivery}=await import('../sms.js');
 for(const [raw,status] of Object.entries({queued:'submitted',sent:'accepted',delivered:'delivered',failed:'failed-delivery',expired:'failed-delivery',rejected:'rejected',blacklisted:'rejected'})){
  const result=await hashDelivery('hash-test-id',hashEnv,async(url,opt)=>{
   assert.equal(url,'https://api.hashback.co.ke/sms/status?id=hash-test-id');assert.equal(opt.method,'GET');
   return response({success:true,sms:{id:'hash-test-id',status:raw,refunded:false}},200);
  });
  assert.deepEqual(result,{status,providerStatus:raw,refunded:false});
 }
 for(const payload of [{success:true,sms:{id:'not-mine',status:'delivered'}},{success:true,sms:{status:'unrecognized'}},{success:true,status:'sent',sms:{status:'delivered'}},{success:false,sms:{status:'delivered'}}]){
  await assert.rejects(hashDelivery('hash-test-id',hashEnv,async()=>response(payload,200)));
 }
 const result=await hashDelivery('hash-test-id',hashEnv,async()=>response({success:true,sms:{status:'sent'}},200));
 assert.equal(result.status,'accepted');
});
test('HashSMS wallet read uses secure GET, accepts validated amounts and never estimates missing balance',async()=>{
 const {hashBalance}=await import('../sms.js');
 const wallet=await hashBalance(hashEnv,async(url,opt)=>{
  assert.equal(url,'https://api.hashback.co.ke/sms/balance');assert.equal(opt.method,'GET');assert.equal(opt.headers.Authorization,'Bearer mock-only');
  return response({success:true,balance:'99.65',units:284,rate:0.35,wallet:'kes'},200);
 });
 assert.deepEqual(wallet,{kind:'kes',balance:99.65,units:284,rate:0.35});
 assert.deepEqual(await hashBalance(hashEnv,async()=>response({success:true,balance:{balance:0,units:0,rate:'0.35'}},200)),{kind:'kes',balance:0,rate:0.35,units:0});
 assert.deepEqual(await hashBalance(hashEnv,async()=>response({success:true,wallet:'units',units:12},200)),{kind:'units',balance:null,rate:null,units:12});
 await assert.rejects(hashBalance(hashEnv,async()=>response({success:true,balance:-1,units:'unavailable'},200)),/invalid wallet/);
});
