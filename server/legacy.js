import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {seed} from './demo-seed.js';
import {period,monthNow,monthLabel,localDate,whole,kenyaPhone,statement,createInvoice,billedInvoice,importTenants,smsConfig} from './billing.js';
import {sendSms,sendHashTest,hashDelivery} from './sms.js';
import {buildSmsMonitor,readWallet,canCheckDelivery,applyDeliveryCheck} from './sms-monitor.js';
const dir=path.dirname(fileURLToPath(import.meta.url));
const storage=process.env.DATA_FILE||path.join(dir,'data','workspace.json');
const password=process.env.ADMIN_PASSWORD||'';
const sessionSecret=crypto.randomBytes(32);
const app=express();app.disable('x-powered-by');
app.use(cors({origin:(origin,cb)=>cb(null,!origin||['https://rent-flow-app-kappa.vercel.app','http://localhost:5173','http://127.0.0.1:5173',...(process.env.ALLOWED_ORIGINS||'').split(',')].includes(origin))}));
app.use(express.json({limit:'128kb'}));
const fail=(res,message,code=400)=>res.status(code).json({error:message});
const initial=()=>{const d=structuredClone(seed);d.tenants.forEach(t=>t.demo=true);d.properties.push({id:'california',name:'California',location:'Not specified',type:'Mixed-use',units:3,payment:{paybill:'DEMO',account:'CAL-{unit}',verified:false}});d.smsLogs=[];return d;};
fs.mkdirSync(path.dirname(storage),{recursive:true,mode:0o700});
const write=d=>{const temp=storage+'.tmp';fs.writeFileSync(temp,JSON.stringify(d,null,2),{mode:0o600});fs.renameSync(temp,storage);};
const read=()=>{const d=JSON.parse(fs.readFileSync(storage,'utf8'));d.smsLogs??=[];return d;};
if(!fs.existsSync(storage))write(initial());
const equals=(a,b)=>crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(),crypto.createHash('sha256').update(String(b)).digest());
const signature=s=>crypto.createHmac('sha256',sessionSecret).update(s).digest('hex');
const token=()=>{const payload=String(Date.now()+8*60*60*1000)+'.'+crypto.randomBytes(16).toString('hex');return payload+'.'+signature(payload);};
const valid=t=>{const [expires,nonce,sig,...rest]=String(t||'').split('.');return !rest.length&&!!nonce&&!!sig&&Number(expires)>Date.now()&&equals(sig,signature(expires+'.'+nonce));};
const attempts=new Map();
app.get('/api/health',(_,res)=>res.json({ok:true,mode:'private-workspace',configured:password.length>=16}));
app.post('/api/login',(req,res)=>{if(password.length<16)return fail(res,'Set ADMIN_PASSWORD (at least 16 characters) on the backend first.',503);const key=req.ip;const now=Date.now();for(const [k,v] of attempts)if(v.until<now)attempts.delete(k);const a=attempts.get(key)||{count:0,until:now+60000};if(a.count>=8)return fail(res,'Too many attempts; wait one minute.',429);if(!equals(req.body.password||'',password)){a.count++;attempts.set(key,a);return fail(res,'Invalid password',401);}attempts.delete(key);res.json({token:token()});});
app.post('/api/sms/delivery/:secret',express.urlencoded({extended:false,limit:'16kb'}),(req,res)=>{
 const secret=process.env.AT_DELIVERY_SECRET||'';if(secret.length<32||!equals(req.params.secret,secret))return fail(res,'Not found',404);
 const statuses={success:'delivered',failed:'failed-delivery',rejected:'rejected',submitted:'submitted',buffered:'buffered'};
 const status=statuses[String(req.body.status||'').toLowerCase()],id=String(req.body.id||'');
 if(!status||!id)return fail(res,'Invalid delivery report');
 const d=read(),log=d.smsLogs.find(l=>l.providerId===id&&(!l.provider||l.provider==='africastalking'));
 if(log&&!['delivered','failed-delivery','rejected'].includes(log.status)){log.status=status;log.deliveryAt=new Date().toISOString();write(d);}
 res.status(200).send('OK');
});
app.use('/api',(req,res,next)=>{res.set('Cache-Control','no-store');if(password.length<16)return fail(res,'Admin workspace not configured.',503);if(!valid(req.headers.authorization?.replace(/^Bearer /,'')))return fail(res,'Sign in to the private workspace.',401);next();});
app.get('/api/state',(_,res)=>res.json({...read(),mode:'private',sms:smsConfig()}));
app.get('/api/sms/monitor',async(req,res)=>res.json({...buildSmsMonitor([{id:null,name:'Private workspace',ledger:read()}],{administrator:true,query:req.query}),wallet:await readWallet(process.env)}));

app.post('/api/import', (req,res)=>{try{const d=read();const result=importTenants(d,req.body);write(d);res.json(result);}catch(e){fail(res,e.message);}});
app.post('/api/properties',(req,res)=>{const {name,location,type,units}=req.body;if(typeof name!=='string'||!name.trim()||typeof location!=='string'||!location.trim())return fail(res,'Property name and location required');const d=read();if(d.properties.some(p=>p.name.toLowerCase()===name.trim().toLowerCase()))return fail(res,'Property already exists',409);const item={id:crypto.randomUUID(),name:name.trim().slice(0,100),location:location.trim().slice(0,100),type:String(type||'Apartments').slice(0,40),units:Math.max(0,Math.floor(Number(units)||0)),payment:{paybill:'',account:'',verified:false}};d.properties.push(item);write(d);res.status(201).json(item);});
app.put('/api/properties/:id/payment',(req,res)=>{const d=read(),p=d.properties.find(x=>x.id===req.params.id);const paybill=String(req.body.paybill||'').trim(),account=String(req.body.account||'').trim(),verified=req.body.verified===true;if(!p)return fail(res,'Property not found',404);if(verified&&(!/^\d{5,7}$/.test(paybill)||!account||/demo|placeholder|test/i.test(account)))return fail(res,'Enter genuine Paybill and account instructions before confirming');p.payment={paybill:paybill.slice(0,20),account:account.slice(0,80),verified};write(d);res.json(p.payment);});
app.post('/api/tenants',(req,res)=>{const {name,phone,unit,propertyId,rent,email}=req.body;const d=read();if(!name?.trim()||!unit?.trim()||!d.properties.some(p=>p.id===propertyId)||!whole(rent)||Number(rent)<=0||!kenyaPhone(phone))return fail(res,'Enter a name, unit, property, Kenyan phone and valid rent');if(d.tenants.some(t=>t.propertyId===propertyId&&t.unit.toLowerCase()===unit.trim().toLowerCase()))return fail(res,'Unit already has a tenant',409);const item={id:crypto.randomUUID(),name:String(name).trim().slice(0,100),phone:kenyaPhone(phone),email:String(email||'').slice(0,100),unit:String(unit).trim().slice(0,30),propertyId,rent:Number(rent),demo:false};d.tenants.push(item);write(d);res.status(201).json(item);});
app.post('/api/invoices',(req,res)=>{try{const d=read(),t=d.tenants.find(x=>x.id===req.body.tenantId),p=period(req.body.month);if(!t||!p)return fail(res,'Valid tenant and month required');const i=createInvoice(d,t,p,{rent:req.body.rent??t.rent,water:req.body.water??0,due:req.body.due||p+'-05'});write(d);res.status(201).json(i);}catch(e){fail(res,e.message);}});
app.post('/api/billing/generate',(req,res)=>{const d=read(),p=period(req.body.month),propertyId=req.body.propertyId;if(!p||!d.properties.some(x=>x.id===propertyId))return fail(res,'Select a valid property and month');if(p>monthNow())return fail(res,'Future periods cannot be generated yet');let count=0;for(const t of d.tenants.filter(t=>t.propertyId===propertyId)){if(!billedInvoice(d,t,p)){createInvoice(d,t,p);count++;}}write(d);res.json({count});});
app.put('/api/invoices/:id/water',(req,res)=>{const d=read(),i=d.invoices.find(i=>i.id===req.params.id),water=Number(req.body.water);if(!i||!whole(water))return fail(res,'Valid invoice and nonnegative water charge required');const rent=i.rent??i.amount-(i.water||0);if(rent+water<i.paid)return fail(res,'New total cannot be below recorded payments');i.rent=rent;i.water=water;i.amount=rent+water;write(d);res.json(i);});
app.post('/api/payments/record',(req,res)=>{const {invoiceId,amount,method,reference}=req.body;const d=read(),inv=d.invoices.find(x=>x.id===invoiceId),n=Number(amount);if(!inv||!Number.isSafeInteger(n)||n<=0||n>inv.amount-inv.paid)return fail(res,'Enter an amount within the outstanding balance');const t=d.tenants.find(t=>t.id===inv.tenantId);const demo=!!t?.demo;const ref=demo?'DEMO-'+crypto.randomBytes(4).toString('hex').toUpperCase():String(reference||'').trim().slice(0,100);if(!ref||(!demo&&d.payments.some(p=>p.reference===ref)))return fail(res,'Provide a unique verified payment reference');const p={id:crypto.randomUUID(),invoiceId,amount:n,date:new Date().toISOString(),method:['M-Pesa','Bank transfer','Cash'].includes(method)?method:'M-Pesa',reference:ref,demo};inv.paid+=n;d.payments.unshift(p);d.activities.unshift({id:crypto.randomUUID(),message:`${t?.name||'Tenant'} payment recorded: KES ${n.toLocaleString()}`,time:'Just now',kind:'paid'});write(d);res.status(201).json(p);});
app.get('/api/statements',(req,res)=>{const d=read(),p=period(req.query.month)||monthNow(),propertyId=req.query.propertyId;res.json({month:p,statements:d.tenants.filter(t=>!propertyId||t.propertyId===propertyId).map(t=>statement(d,t,p)),sms:smsConfig()});});
let sending=false;
const protectedStatuses=['accepted','sandbox-accepted','sending','unknown','delivered','submitted','buffered','failed-delivery','rejected'];
async function sendBatch(statements,p,{scheduled=false}={}){
 if(sending)throw Error('Another notification batch is running');
 const config=smsConfig();if(!config.ready)throw Error('SMS provider is not configured');
 if(config.mode==='test')throw Error('Tenant SMS is disabled in test mode');
 if(config.mode==='live'&&statements.some(s=>s.demo||!s.phone||!s.verifiedPayment||!s.invoiceId))throw Error('Live batches require saved invoices, real tenants and confirmed property payment instructions');
 sending=true;const results=[];
 try{for(const s of statements){let data=read();const previous=data.smsLogs.find(l=>l.tenantId===s.tenantId&&l.month===p&&l.mode===config.mode&&(protectedStatuses.includes(l.status)||(scheduled&&l.status==='failed')));if(previous){results.push({...previous,skipped:true});continue;}
 const log={id:crypto.randomUUID(),tenantId:s.tenantId,month:p,mode:config.mode,provider:config.provider,status:'sending',createdAt:new Date().toISOString(),name:s.name};data.smsLogs.unshift(log);write(data);
 try{Object.assign(log,await sendSms(s));}catch(e){log.status=e.definitive?'failed':'unknown';log.error=e.message;}
 data=read();Object.assign(data.smsLogs.find(l=>l.id===log.id),log);write(data);results.push(log);
 }return results;}finally{sending=false;}
}
app.post('/api/sms/send',async(req,res)=>{const d=read(),p=period(req.body.month),ids=req.body.tenantIds;if(!p||p!==monthNow()||!Array.isArray(ids)||!ids.length||ids.length>100||req.body.confirm!==true)return fail(res,'Select tenants in the current month and confirm sending');const statements=[...new Set(ids)].map(id=>{const t=d.tenants.find(x=>x.id===id);return t?statement(d,t,p):null;});if(statements.some(s=>!s))return fail(res,'Unknown tenant');try{res.json({results:await sendBatch(statements,p)});}catch(e){fail(res,e.message,409);}});
app.post('/api/sms/test',async(req,res)=>{
 const config=smsConfig();
 if(config.provider!=='hashsms'||config.mode!=='test'||!config.ready||req.body.confirm!==true)return fail(res,'Configure HashSMS test mode and confirm a real test SMS');
 if(sending)return fail(res,'Another notification batch is running',409);
 const d=read();
 if(d.smsLogs.some(l=>l.mode==='test'&&Date.now()-Date.parse(l.createdAt)<60000))return fail(res,'Wait one minute before sending another test',429);
 sending=true;
 const log={id:crypto.randomUUID(),name:'Configured test phone (••'+config.testPhoneLast4+')',month:monthNow(),mode:'test',provider:'hashsms',status:'sending',createdAt:new Date().toISOString()};
 try{
  d.smsLogs.unshift(log);write(d);
  try{Object.assign(log,await sendHashTest());}catch(e){log.status=e.definitive?'failed':'unknown';log.error=e.message;}
  const updated=read();Object.assign(updated.smsLogs.find(l=>l.id===log.id),log);write(updated);
  res.json(log);
 }finally{sending=false;}
});
app.post('/api/sms/history/:id/status',async(req,res)=>{
 const log=read().smsLogs.find(l=>l.id===req.params.id);
 if(!log||log.provider!=='hashsms'||!log.providerId)return fail(res,'HashSMS message ID not available',404);
 if(['delivered','failed-delivery','rejected'].includes(log.status))return res.json(log);
 if(!canCheckDelivery(log))return fail(res,'Only live or test SMS with a provider reference can be checked',409);
 let report=null;try{report=await hashDelivery(log.providerId);}catch{}
 const d=read(),current=d.smsLogs.find(l=>l.id===log.id);
 if(!current)return fail(res,'Message no longer exists',404);
 applyDeliveryCheck(current,report);write(d);res.json(current);
});
app.put('/api/properties/:id/schedule',(req,res)=>{const d=read(),p=d.properties.find(p=>p.id===req.params.id);const day=Number(req.body.day),enabled=req.body.enabled===true;if(!p||!Number.isInteger(day)||day<1||day>28)return fail(res,'Choose a monthly day between 1 and 28');if(enabled&&(!p.payment?.verified||smsConfig().mode!=='live'||!smsConfig().ready))return fail(res,'Automatic live SMS requires confirmed payment instructions and a configured live provider');p.schedule={enabled,day};write(d);res.json(p.schedule);});
async function scheduleTick(){
 if(process.env.SMS_SCHEDULE_ENABLED!=='true'||smsConfig().mode!=='live'||!smsConfig().ready||sending||password.length<16)return;
 const date=localDate(),p=date.slice(0,7),day=Number(date.slice(8,10));const hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Africa/Nairobi'}).format(new Date()));
 if(hour<9)return;
 const d=read();const candidates=d.tenants.filter(t=>{const property=d.properties.find(p=>p.id===t.propertyId);return !t.demo&&property?.schedule?.enabled&&day>=property.schedule.day&&property.payment?.verified&&kenyaPhone(t.phone)&&!d.smsLogs.some(l=>l.tenantId===t.id&&l.month===p&&l.mode==='live')});
 // Only send invoices explicitly prepared by administrator, so water and arrears can be reviewed.
 const statements=candidates.map(t=>statement(d,t,p)).filter(s=>s.invoiceId&&s.verifiedPayment);
 if(statements.length)try{await sendBatch(statements,p,{scheduled:true});}catch(e){console.error('SMS scheduling failed:',e.message);}
}
setInterval(()=>{scheduleTick().catch(()=>console.error('SMS scheduler failed'));},60_000).unref();
app.post('/api/reset',(_,res)=>{const d=read();if(d.tenants.some(t=>!t.demo))return fail(res,'Reset disabled when real tenant records exist',409);write(initial());res.json({ok:true});});
const dist=path.resolve(dir,'../client/dist');if(fs.existsSync(dist)){app.use(express.static(dist));app.get('/{*path}',(_,res)=>res.sendFile(path.join(dist,'index.html')));}
app.use((err,req,res,next)=>{console.error('Request failed:',err.name);if(!res.headersSent)res.status(500).json({error:'Unable to complete request'});});
app.listen(process.env.PORT||4000,()=>console.log('IMARA private API running'));
