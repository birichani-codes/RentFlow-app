import {kenyaPhone,smsConfig,sendViaAT} from './billing.js';

const base='https://api.hashback.co.ke/sms';
const testMessage='IMARA Property Group: RentFlow SMS connection test. No payment is required.';
const deliveryStates=new Map([
 ['queued','submitted'],['sent','accepted'],['delivered','delivered'],
 ['failed','failed-delivery'],['rejected','rejected'],['expired','failed-delivery'],['blacklisted','rejected']
]);
const definitiveErrors=new Map([
 ['INSUFFICIENT_FUNDS','HashSMS wallet has insufficient funds'],
 ['SENDER_NOT_FOUND','HashSMS Sender ID not available'],
 ['SENDER_SUSPENDED','HashSMS Sender ID suspended'],
 ['GLOBAL_PERMANENTLY_BLOCKED','HashSMS shared Sender ID unavailable; check account'],
 ['NO_RECIPIENTS','HashSMS rejected recipient'],
 ['TEMPLATE_VARS_MISSING','HashSMS template validation failed']
]);
const definedRejection=(message)=>Object.assign(Error(message),{definitive:true});
async function request(endpoint,env,fetcher,body){
 if(!env.HASHSMS_API_KEY)throw definedRejection('HashSMS API key missing');
 let response;
 try{
  response=await fetcher(base+endpoint,{
   method:body?'POST':'GET',
   headers:{Authorization:'Bearer '+env.HASHSMS_API_KEY,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)
  });
 }catch{throw Error('HashSMS connection failed; outcome unconfirmed');}
 let data;
 try{data=await response.json();}catch{throw Error('HashSMS returned an unreadable response');}
 if(!response.ok){
  const code=data?.error?.code??data?.code??data?.error;
  if([400,402,403].includes(response.status)&&definitiveErrors.has(code))throw definedRejection(definitiveErrors.get(code));
  if(response.status===401)throw definedRejection('HashSMS authentication failed');
  throw Error('HashSMS HTTP '+response.status+'; outcome unconfirmed');
 }
 if(data?.success!==true)throw Error('HashSMS did not confirm success');
 return data;
}
const numeric=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:null;
function mapResult(data){
 const status=deliveryStates.get(data.status);
 if(typeof data.id!=='string'||!data.id.trim()||!status)throw Error('HashSMS did not return a recognized message ID and status');
 return {providerId:data.id,status,cost:numeric(data.cost),units:numeric(data.units)};
}
async function sendHash(phone,message,env,fetcher){
 const to=kenyaPhone(phone);
 if(!to)throw definedRejection('Invalid Kenyan recipient');
 const body={to,message};
 if(env.HASHSMS_SENDER_ID?.trim())body.sender_id=env.HASHSMS_SENDER_ID.trim();
 return mapResult(await request('/send',env,fetcher,body));
}
export async function sendSms(statement,env=process.env,fetcher=fetch){
 const config=smsConfig(env);
 if(!config.ready)throw definedRejection('SMS provider is not configured');
 if(config.mode==='preview')return {status:'preview',providerId:null};
 if(config.mode==='test')throw definedRejection('Tenant SMS is disabled in test mode');
 if(config.provider==='africastalking')return sendViaAT(statement,env,fetcher);
 if(config.mode!=='live'||statement.demo||!statement.verifiedPayment||!statement.invoiceId||!kenyaPhone(statement.phone))throw definedRejection('Live SMS requires real tenant, verified payment instructions and saved invoice');
 return sendHash(statement.phone,statement.text,env,fetcher);
}
export async function sendHashTest(env=process.env,fetcher=fetch){
 const config=smsConfig(env);
 if(config.provider!=='hashsms'||config.mode!=='test'||!config.ready)throw definedRejection('HashSMS test mode is not configured');
 return sendHash(env.HASHSMS_TEST_PHONE,testMessage,env,fetcher);
}
// HashSMS status responses may wrap the actual record inside "sms".
 // Never infer delivery from HTTP success or from an unrecognized provider state.
export async function hashDelivery(id,env=process.env,fetcher=fetch){
 if(typeof id!=='string'||!id.trim())throw Error('Missing message ID');
 const data=await request('/status?'+new URLSearchParams({id}),env,fetcher);
 const nested=data.sms&&typeof data.sms==='object'&&!Array.isArray(data.sms)?data.sms:null;
 const record=nested||data;
 const raw=typeof record.status==='string'?record.status.toLowerCase():null;
 const status=deliveryStates.get(raw);
 const conflictingState=nested&&deliveryStates.has(data.status)&&data.status!==raw;
 if(!status||conflictingState||[data.id,record.id].some(v=>v!==undefined&&v!==id))throw Error('HashSMS did not confirm message status');
 return {status,providerStatus:raw,...(typeof record.refunded==='boolean'?{refunded:record.refunded}:{})};
}
export async function hashStatus(id,env=process.env,fetcher=fetch){
 return (await hashDelivery(id,env,fetcher)).status;
}
const amount=value=>{
 if(typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value))value=Number(value);
 return numeric(value);
};
export async function hashBalance(env=process.env,fetcher=fetch){
 const data=await request('/balance',env,fetcher);
 const record=data.balance&&typeof data.balance==='object'&&!Array.isArray(data.balance)?data.balance:data;
 const kind=(record.wallet||data.wallet)==='units'?'units':'kes';
 const balance=kind==='kes'?amount(record.balance):null,rate=amount(record.rate),units=amount(record.units);
 if((balance===null&&units===null)||(units!==null&&!Number.isSafeInteger(units)))throw Error('HashSMS returned an invalid wallet response');
 return {kind,balance,rate,units};
}
