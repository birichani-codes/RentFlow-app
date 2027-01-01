import {period} from './billing.js';
import {hashBalance} from './sms.js';

export const finalDeliveryStates=new Set(['delivered','failed-delivery','rejected']);
const failures=new Set(['failed','failed-delivery','rejected']);
const pending=new Set(['sending','submitted','buffered','accepted']);
const allowedProviderStates=new Set(['queued','sent','delivered','failed','rejected','expired','blacklisted']);
const safeNumber=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
const realMode=l=>l.mode==='live'||l.mode==='test';
export const statusBucket=l=>!realMode(l)?'simulation':l.status==='delivered'?'delivered':failures.has(l.status)?'failed':pending.has(l.status)?'pending':'unknown';
export function canCheckDelivery(l){
 return realMode(l)&&l.provider==='hashsms'&&typeof l.providerId==='string'&&!!l.providerId&&!finalDeliveryStates.has(l.status);
}
// A failed lookup never changes an already accepted message into a failed delivery.
export function applyDeliveryCheck(log,report,checkedAt=new Date().toISOString()){
 if(finalDeliveryStates.has(log.status))return log;
 log.lastCheckedAt=checkedAt;
 if(!report){log.checkError='Delivery lookup unavailable. Previous status preserved.';return log;}
 const fresh=typeof report==='string'?{status:report}:report;
 if(!['submitted','accepted',...finalDeliveryStates].includes(fresh?.status)){log.checkError='Delivery lookup returned an unrecognized state. Previous status preserved.';return log;}
 delete log.checkError;
 if(!(log.status==='accepted'&&fresh.status==='submitted')){
  log.status=fresh.status;
  if(allowedProviderStates.has(fresh.providerStatus))log.providerStatus=fresh.providerStatus;
  if(finalDeliveryStates.has(fresh.status))log.deliveryAt=checkedAt;
 }
 if(typeof fresh.refunded==='boolean')log.refunded=fresh.refunded;
 return log;
}
export async function readWallet(env,providerBalance=hashBalance){
 if(!env.HASHSMS_API_KEY)return {state:'not-configured'};
 try{return {state:'available',...await providerBalance(env),checkedAt:new Date().toISOString()};}
 catch{return {state:'unavailable',message:'HashSMS wallet could not be retrieved. Try refreshing later.'};}
}
export function buildSmsMonitor(workspaces,{administrator=false,query={}}={}){
 const month=query.month?period(query.month):null;
 const mode=['real','live','test','simulation','all'].includes(query.mode)?query.mode:'real';
 const bucket=['delivered','pending','failed','unknown','simulation'].includes(query.status)?query.status:null;
 const requestedWorkspace=administrator&&query.workspace?String(query.workspace):null;
 const pageSize=25;
 const scoped=workspaces.filter(w=>!requestedWorkspace||w.id===requestedWorkspace);
 const data=scoped.flatMap(w=>(w.ledger.smsLogs||[]).filter(l=>administrator||l.mode!=='test').map(l=>{
  const t=(w.ledger.tenants||[]).find(t=>t.id===l.tenantId);
  const p=(w.ledger.properties||[]).find(p=>p.id===t?.propertyId);
  return {id:l.id,workspaceId:w.id,workspaceName:w.name,name:l.name||'Unknown recipient',unit:t?.unit||null,property:p?.name||null,
   month:period(l.month)||l.month||null,mode:l.mode||'unknown',provider:l.provider||'africastalking',status:l.status||'unknown',
   bucket:statusBucket(l),cost:safeNumber(l.cost),units:safeNumber(l.units),createdAt:l.createdAt||null,
   lastCheckedAt:l.lastCheckedAt||null,deliveryAt:finalDeliveryStates.has(l.status)?l.deliveryAt||null:null,
   providerId:l.providerId||null,providerStatus:allowedProviderStates.has(l.providerStatus)?l.providerStatus:null,
   refunded:l.refunded===true,checkError:typeof l.checkError==='string'?l.checkError.slice(0,180):null,
   error:typeof l.error==='string'?l.error.slice(0,180):null,canCheck:canCheckDelivery(l)};
 }));
 const records=data.filter(l=>(!query.month||l.month===month)&&(
  mode==='all'||(mode==='real'&&realMode(l))||(mode==='simulation'&&!realMode(l))||mode===l.mode
 ));
 const actual=records.filter(realMode);
 const summary={attempts:actual.length,delivered:0,pending:0,failed:0,unknown:0,knownCost:0,units:0,unknownCost:0,refunded:0,simulations:records.length-actual.length};
 for(const l of actual){
  summary[l.bucket]++;if(l.cost===null)summary.unknownCost++;else summary.knownCost+=l.cost;
  summary.units+=l.units??0;if(l.refunded)summary.refunded++;
 }
 summary.knownCost=Math.round(summary.knownCost*100)/100;
 const filtered=records.filter(l=>!bucket||l.bucket===bucket).sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
 const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
 const inputPage=Number(query.page),page=Number.isSafeInteger(inputPage)&&inputPage>0?Math.min(pages,inputPage):1;
 return {summary,rows:filtered.slice((page-1)*pageSize,page*pageSize),page,pages,total:filtered.length,
  workspaces:administrator?workspaces.map(w=>({id:w.id,name:w.name})):[],
  months:[...new Set(scoped.flatMap(w=>(w.ledger.smsLogs||[]).filter(l=>administrator||l.mode!=='test').map(l=>period(l.month)).filter(Boolean)))].sort().reverse()};
}
