import express from 'express';
import cors from 'cors';
import {uuid,email,name,validPassword,publicUser,safeEqual} from './auth.js';
import {ensure,HttpError} from './store.js';
import {period,monthNow,localDate,whole,kenyaPhone,statement,createInvoice,billedInvoice,importTenants,smsConfig,paymentAccount} from './billing.js';
import {sendSms,sendHashTest,hashDelivery,hashBalance} from './sms.js';
import {buildSmsMonitor,readWallet,canCheckDelivery,applyDeliveryCheck} from './sms-monitor.js';
import {billingSchedule} from './auto-billing.js';

const terminal=['delivered','failed-delivery','rejected'];
const protectedStatuses=['accepted','sandbox-accepted','sending','unknown','delivered','submitted','buffered','failed-delivery','rejected'];
const isId=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const string=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
const found=(items,id,message)=>{const result=items.find(x=>x.id===id);ensure(result,404,message);return result;};
const authHeader=req=>String(req.headers.authorization||'').replace(/^Bearer /,'');
const fail=(res,message,status=400)=>res.status(status).json({error:message});
function smsFor(w,actor,env){
 const current=smsConfig(env);
 if(!w.active||(!w.sms_enabled&&current.mode!=='preview'&&!(current.mode==='test'&&actor?.role==='admin'))||(current.mode==='test'&&actor?.role!=='admin')||(current.mode==='sandbox'&&actor?.role!=='admin'))return {...env,SMS_MODE:'preview'};
 return env;
}
function configFor(w,actor,env){const c=smsConfig(smsFor(w,actor,env));return {...c,workspaceLiveEnabled:w.sms_enabled, ...(actor?.role!=='admin'?{testPhoneLast4:null}:{})};}
function tenantView(w,u,env){
 const d=w.ledger,t=found(d.tenants,u.tenant_id,'Your tenancy record is unavailable'),p=found(d.properties,t.propertyId,'Property not found');
 const invoices=d.invoices.filter(i=>i.tenantId===t.id),ids=new Set(invoices.map(i=>i.id));
 const s=statement(d,t,monthNow());
 // Never expose unverified payment instructions to tenants.
 const account=s.verifiedPayment?paymentAccount(t,p):null;
 return {mode:'multi',role:'tenant',user:publicUser(u),workspace:{id:w.id,name:w.name},tenant:t,
  property:{id:p.id,name:p.name,location:p.location,type:p.type,payment:s.verifiedPayment?{paybill:p.payment.paybill,account}:null},
  statement:{month:s.month,arrears:s.arrears,rent:s.rent,water:s.water,paid:s.paid,balance:s.balance,invoiceId:s.invoiceId,verifiedPayment:s.verifiedPayment},
  invoices,payments:d.payments.filter(p=>ids.has(p.invoiceId)),maintenance:d.maintenance.filter(m=>m.tenantId===t.id),
  notifications:d.smsLogs.filter(l=>l.tenantId===t.id&&l.mode==='live').map(({id,month,status,createdAt})=>({id,month,status,createdAt}))};
}
export function createApp(store,{env=process.env,providerSend=sendSms,providerTest=sendHashTest,providerStatus=hashDelivery,providerBalance=hashBalance}={}){
 const app=express();app.disable('x-powered-by');
 const origins=new Set(['https://rent-flow-app-kappa.vercel.app','http://localhost:5173','http://127.0.0.1:5173',...(env.ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean)]);
 app.use(cors({origin:(origin,cb)=>cb(null,!origin||origins.has(origin))}));
 app.use(express.json({limit:'128kb'}));
 app.use('/api',(_,res,next)=>{res.set('Cache-Control','no-store');next();});
 const limits=new Map();
 function limit(key,max=8){
  const now=Date.now();for(const [k,v] of limits)if(v.until<now)limits.delete(k);
  if(limits.size>5000)throw new HttpError(429,'Too many requests. Please retry later.');
  const v=limits.get(key)||{count:0,until:now+60000};ensure(v.count<max,429,'Too many attempts; wait one minute');v.count++;limits.set(key,v);
 }
 app.get('/api/health',async(_,res)=>{await store.db.query('SELECT 1');res.json({ok:true,mode:'multi',configured:true});});
 app.post('/api/login',async(req,res)=>{limit('login-ip:'+req.ip,40);const address=email(req.body.email);ensure(address,400,'Enter a valid email address');limit('login-email:'+address);res.json(await store.login(address,req.body.password));});
 app.post('/api/activate',async(req,res)=>{limit('activation:'+req.ip,20);ensure(validPassword(req.body.password),400,'Choose a password of 12–128 characters');res.json(await store.activate(req.body.token,req.body.password));});
 app.post('/api/sms/delivery/:secret',express.urlencoded({extended:false,limit:'16kb'}),async(req,res)=>{
  const secret=env.AT_DELIVERY_SECRET||'';if(secret.length<32||!safeEqual(req.params.secret,secret))return fail(res,'Not found',404);
  const states={success:'delivered',failed:'failed-delivery',rejected:'rejected',submitted:'submitted',buffered:'buffered'};
  const status=states[String(req.body.status||'').toLowerCase()],id=String(req.body.id||'');ensure(status&&id,400,'Invalid delivery report');
  // Locate exactly one matching workspace, including suspended ones; this callback never sends messages.
  await store.tx(async c=>{
   const candidates=(await c.query("SELECT w.id FROM rentflow_workspaces w WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(w.ledger->'smsLogs') l WHERE l->>'providerId'=$1 AND COALESCE(l->>'provider','africastalking')='africastalking')",[id])).rows;
   if(candidates.length!==1)return;
   const w=await store.workspace(candidates[0].id,c,true),log=w.ledger.smsLogs.find(l=>l.providerId===id&&(!l.provider||l.provider==='africastalking'));
   if(log&&!terminal.includes(log.status)){log.status=status;log.deliveryAt=new Date().toISOString();await c.query('UPDATE rentflow_workspaces SET ledger=$2 WHERE id=$1',[w.id,JSON.stringify(w.ledger)]);}
  });res.status(200).send('OK');
 });
 app.use('/api',async(req,res,next)=>{
  const u=await store.authenticate(authHeader(req));if(!u)return fail(res,'Sign in to RentFlow',401);req.user=u;next();
 });
 app.post('/api/logout',async(req,res)=>{await store.logout(authHeader(req));res.json({ok:true});});
 app.get('/api/me',(req,res)=>res.json({user:publicUser(req.user)}));
 const admin=(req,res,next)=>req.user.role==='admin'?next():fail(res,'System administrator access required',403);
 app.get('/api/admin/overview',admin,async(req,res)=>res.json({workspaces:await store.overview(),audit:await store.recentAudit()}));
 app.get('/api/admin/sms/monitor',admin,async(req,res)=>{
  // Platform-wide data is only returned to the system administrator.
  const rows=(await store.db.query('SELECT id,name,ledger FROM rentflow_workspaces ORDER BY name')).rows;
  res.json({...buildSmsMonitor(rows,{administrator:true,query:req.query}),wallet:await readWallet(env,providerBalance)});
 });
 app.post('/api/admin/landlords',admin,async(req,res)=>{
  const organization=name(req.body.organization),address=email(req.body.email),label=name(req.body.name);
  ensure(organization&&address&&label,400,'Enter landlord name, email and organization');
  res.status(201).json(await store.createLandlord(req.user,{organization,address,label}));
 });
 app.put('/api/admin/landlords/:id/status',admin,async(req,res)=>{ensure(typeof req.body.active==='boolean'||typeof req.body.smsEnabled==='boolean',400,'Choose an access or SMS setting');res.json(await store.setWorkspace(req.user,req.params.id,req.body));});
 app.post('/api/admin/landlords/:id/invite',admin,async(req,res)=>{ensure(isId(req.body.userId),400,'Invalid account');res.json(await store.renewInvite(req.user,req.params.id,req.body.userId,'landlord'));});
 // A landlord's workspace comes exclusively from their authenticated account. An administrator
 // may deliberately select a workspace; a tenant may never substitute an ID.
 app.use('/api',async(req,res,next)=>{
  const selected=req.get('X-Workspace-Id'),u=req.user;
  if(u.role!=='admin'&&selected&&selected!==u.workspace_id)return fail(res,'Workspace access denied',403);
  const id=u.role==='admin'?selected:u.workspace_id;
  if(id){const w=await store.workspace(id);if(!w.active&&u.role!=='admin')return fail(res,'Workspace suspended',403);req.workspace=w;}
  next();
 });
 app.get('/api/state',async(req,res)=>{
  const u=req.user,w=req.workspace;
  if(u.role==='admin'&&!w)return res.json({mode:'multi',role:'admin',user:publicUser(u),workspaces:await store.overview(),audit:await store.recentAudit(),sms:smsConfig(env)});
  ensure(w,403,'Select a landlord workspace');
  if(u.role==='tenant')return res.json(tenantView(w,u,env));
  return res.json({...w.ledger,smsLogs:u.role==='admin'?w.ledger.smsLogs:w.ledger.smsLogs.filter(l=>l.mode!=='test'),mode:'multi',role:u.role,user:publicUser(u),workspace:{id:w.id,name:w.name,active:w.active},sms:configFor(w,u,env)});
 });
 // Tenant-only and operator-only routes have independent server-side guards.
 const scope=(req,res,next)=>req.workspace?next():fail(res,'Select a landlord workspace',403);
 const operator=(req,res,next)=>req.user.role!=='tenant'?next():fail(res,'Landlord or administrator access required',403);
 const writable=(req,res,next)=>req.workspace.active?next():fail(res,'Workspace suspended',403);
 const work=(req,action,fn)=>store.mutate(req.workspace.id,req.user,action,fn);
 app.get('/api/sms/monitor',scope,operator,async(req,res)=>{
  const administrator=req.user.role==='admin';
  // Landlords only see their workspace costs, never the shared provider wallet or admin test messages.
  res.json({...buildSmsMonitor([req.workspace],{administrator,query:req.query}),
   wallet:administrator?await readWallet(env,providerBalance):{state:'restricted'}});
 });
 app.post('/api/maintenance',scope,writable,async(req,res)=>{
  ensure(req.user.role==='tenant',403,'Only a tenant may submit a maintenance request');
  const subject=string(req.body.subject,100),description=string(req.body.description,2000);ensure(subject&&description,400,'Enter a subject and description');
  const result=await work(req,'maintenance.create',d=>{
   const t=found(d.tenants,req.user.tenant_id,'Tenancy not found');
   const item={id:uuid(),tenantId:t.id,propertyId:t.propertyId,subject,description,status:'open',createdAt:new Date().toISOString()};d.maintenance.unshift(item);return item;
  });res.status(201).json(result);
 });
 app.put('/api/maintenance/:id',scope,operator,writable,async(req,res)=>{
  ensure(['open','in-progress','resolved'].includes(req.body.status),400,'Invalid maintenance status');
  res.json(await work(req,'maintenance.update',d=>{const item=found(d.maintenance,req.params.id,'Request not found');item.status=req.body.status;item.updatedAt=new Date().toISOString();return item;}));
 });
 app.get('/api/statements',scope,async(req,res)=>{
  const w=req.workspace,d=w.ledger,p=period(req.query.month)||monthNow();
  if(req.user.role==='tenant'){
   const t=found(d.tenants,req.user.tenant_id,'Tenancy not found');if(req.query.propertyId&&req.query.propertyId!==t.propertyId)return fail(res,'Property access denied',403);
   const s=statement(d,t,p);const {text,phone,...safe}=s;return res.json({month:p,statements:[safe]});
  }
  if(req.query.propertyId)found(d.properties,req.query.propertyId,'Property not found');
  return res.json({month:p,statements:d.tenants.filter(t=>!req.query.propertyId||t.propertyId===req.query.propertyId).map(t=>statement(d,t,p)),sms:configFor(w,req.user,env)});
 });
 app.get('/api/accounts/tenants',scope,operator,async(req,res)=>res.json({accounts:await store.tenantAccounts(req.workspace.id)}));
 app.post('/api/accounts/tenants',scope,operator,writable,async(req,res)=>{
  const address=email(req.body.email);ensure(address,400,'Enter a valid email address');
  const result=await work(req,'tenant.account.create',async(d,w,c)=>{
   const t=found(d.tenants,req.body.tenantId,'Tenant not found');ensure(!t.demo,400,'Demo tenants cannot receive accounts');
   return store.invite(c,{role:'tenant',address,label:t.name,workspaceId:w.id,tenantId:t.id,actor:req.user});
  });res.status(201).json(result);
 });
 app.put('/api/accounts/tenants/:id/status',scope,operator,writable,async(req,res)=>{ensure(isId(req.params.id)&&typeof req.body.enabled==='boolean',400,'Invalid account status');res.json(await store.setTenantAccess(req.user,req.workspace.id,req.params.id,req.body.enabled));});
 app.post('/api/accounts/tenants/:id/invite',scope,operator,writable,async(req,res)=>{ensure(isId(req.params.id),400,'Invalid account');res.json(await store.renewInvite(req.user,req.workspace.id,req.params.id,'tenant'));});
 app.post('/api/import',scope,operator,writable,async(req,res)=>res.json(await work(req,'tenants.import',d=>{try{return importTenants(d,req.body);}catch(e){throw new HttpError(400,e.message);}})));
 app.post('/api/properties',scope,operator,writable,async(req,res)=>{
  const label=name(req.body.name),location=string(req.body.location,100);ensure(label&&location,400,'Property name and location required');
  res.status(201).json(await work(req,'property.create',d=>{
   ensure(!d.properties.some(p=>p.name.toLowerCase()===label.toLowerCase()),409,'Property already exists');
   const item={id:uuid(),name:label,location,type:string(req.body.type,40)||'Apartments',units:whole(req.body.units)?Number(req.body.units):0,payment:{paybill:'',account:'',verified:false}};d.properties.push(item);return item;
  }));
 });
 app.put('/api/properties/:id/payment',scope,operator,writable,async(req,res)=>{
  const paybill=string(req.body.paybill,20),account=string(req.body.account,80),verified=req.body.verified===true;
  ensure(!verified||(/^\d{5,7}$/.test(paybill)&&account&&!/demo|placeholder|test/i.test(account)),400,'Enter genuine payment instructions before confirming');
  res.json(await work(req,'property.payment.update',d=>{const p=found(d.properties,req.params.id,'Property not found');const candidate={payment:{paybill,account,verified}};ensure(!verified||(paymentAccount({unit:'House 1',name:'Tenant'},candidate)&&d.tenants.filter(t=>t.propertyId===p.id&&!t.demo).every(t=>paymentAccount(t,candidate))),400,'Payment account template does not resolve for every real tenant. Check house numbers and template placeholders.');p.payment=candidate.payment;if(!verified&&p.schedule)p.schedule.enabled=false;return p.payment;}));
 });
 app.post('/api/tenants',scope,operator,writable,async(req,res)=>{
  const label=name(req.body.name),unit=string(req.body.unit,30),phone=kenyaPhone(req.body.phone),rent=Number(req.body.rent),address=req.body.email?email(req.body.email):'';
  ensure(label&&unit&&phone&&whole(rent)&&rent>0&&address!==null,400,'Enter valid tenant, unit, phone, rent and email');
  res.status(201).json(await work(req,'tenant.create',d=>{
   found(d.properties,req.body.propertyId,'Property not found');ensure(!d.tenants.some(t=>t.propertyId===req.body.propertyId&&t.unit.toLowerCase()===unit.toLowerCase()),409,'Unit already has a tenant');
   const item={id:uuid(),name:label,phone,email:address,unit,propertyId:req.body.propertyId,rent,demo:false};d.tenants.push(item);return item;
  }));
 });
 app.post('/api/invoices',scope,operator,writable,async(req,res)=>{
  const p=period(req.body.month);ensure(p&&p<=monthNow(),400,'Choose a valid current or past month');
  res.status(201).json(await work(req,'invoice.create',d=>{
   const t=found(d.tenants,req.body.tenantId,'Tenant not found');try{return createInvoice(d,t,p,{rent:req.body.rent??t.rent,water:req.body.water??0,due:req.body.due||p+'-05'});}catch(e){throw new HttpError(400,e.message);}
  }));
 });
 app.post('/api/billing/generate',scope,operator,writable,async(req,res)=>{
  const p=period(req.body.month);ensure(p&&p<=monthNow(),400,'Choose a valid current or past month');
  res.json(await work(req,'billing.generate',d=>{found(d.properties,req.body.propertyId,'Property not found');let count=0;for(const t of d.tenants.filter(t=>t.propertyId===req.body.propertyId&&!t.demo)){if(!billedInvoice(d,t,p)){createInvoice(d,t,p);count++;}}return{count};}));
 });
 app.put('/api/properties/:id/billing-schedule',scope,operator,writable,async(req,res)=>{
  ensure(typeof req.body.enabled==='boolean',400,'Choose whether automatic billing is enabled');
  res.json(await work(req,'property.billing-schedule.update',d=>{
   const p=found(d.properties,req.params.id,'Property not found');
   p.billingSchedule=billingSchedule(p,req.body.enabled);return p.billingSchedule;
  }));
 });
 app.put('/api/invoices/:id/water',scope,operator,writable,async(req,res)=>{
  ensure(whole(req.body.water),400,'Enter a nonnegative water charge');
  res.json(await work(req,'invoice.water.update',d=>{const i=found(d.invoices,req.params.id,'Invoice not found'),water=Number(req.body.water),rent=i.rent??i.amount-(i.water||0);ensure(rent+water>=i.paid,400,'New total cannot be below recorded payments');i.rent=rent;i.water=water;i.amount=rent+water;return i;}));
 });
 app.post('/api/payments/record',scope,operator,writable,async(req,res)=>{
  const amount=Number(req.body.amount);ensure(Number.isSafeInteger(amount)&&amount>0,400,'Enter a positive amount');
  res.status(201).json(await work(req,'payment.record',d=>{
   const inv=found(d.invoices,req.body.invoiceId,'Invoice not found');ensure(amount<=inv.amount-inv.paid,400,'Amount exceeds outstanding balance');
   const t=found(d.tenants,inv.tenantId,'Tenant not found'),demo=!!t.demo,reference=demo?'DEMO-'+uuid().slice(0,8):string(req.body.reference,100);
   ensure(reference&&!d.payments.some(p=>p.reference===reference),409,'Provide a unique verified payment reference');
   const p={id:uuid(),invoiceId:inv.id,amount,date:new Date().toISOString(),method:['M-Pesa','Bank transfer','Cash'].includes(req.body.method)?req.body.method:'M-Pesa',reference,demo};
   inv.paid+=amount;d.payments.unshift(p);d.activities.unshift({id:uuid(),message:t.name+' payment recorded: KES '+amount.toLocaleString(),time:'Just now',kind:'paid'});return p;
  }));
 });
 // Reserve notifications in a row-locked transaction before provider calls. Across requests,
 // restarts and provider switching, an accepted or ambiguous live attempt cannot be duplicated.
 async function reserveBatch(id,actor,ids,p,scheduled=false){
  return store.mutate(id,actor,'sms.reserve',(d,w)=>{
   const effective=smsFor(w,actor,env),config=smsConfig(effective);
   ensure(config.ready,409,'SMS provider not configured');
   ensure(config.mode!=='test',409,'Tenant SMS disabled in test mode');
   if(scheduled)ensure(config.mode==='live',409,'Live SMS not enabled');
   const statements=ids.map(id=>statement(d,found(d.tenants,id,'Tenant not found'),p));
   if(config.mode==='live')ensure(statements.every(s=>!s.demo&&s.phone&&s.verifiedPayment&&s.invoiceId),409,'Live SMS needs real tenants, saved invoices and verified payment instructions');
   return statements.map(s=>{
    const previous=d.smsLogs.find(l=>l.tenantId===s.tenantId&&l.month===p&&l.mode===config.mode&&(protectedStatuses.includes(l.status)||(scheduled&&l.status==='failed')));
    if(previous)return {log:{...previous,skipped:true}};
    const log={id:uuid(),tenantId:s.tenantId,name:s.name,month:p,mode:config.mode,provider:config.provider,status:'sending',createdAt:new Date().toISOString()};d.smsLogs.unshift(log);
    return {log,statement:s,effective};
   });
  });
 }
 async function finish(id,log,result){
  // Finalizing already-reserved sends is permitted even if an admin suspends the workspace.
  return store.tx(async c=>{
   const w=await store.workspace(id,c,true),target=found(w.ledger.smsLogs,log.id,'Notification not found');
   Object.assign(target,result);await c.query('UPDATE rentflow_workspaces SET ledger=$2 WHERE id=$1',[id,JSON.stringify(w.ledger)]);return target;
  });
 }
 async function dispatch(id,actor,ids,p,scheduled=false){
  const pending=await reserveBatch(id,actor,ids,p,scheduled),results=[];
  for(const item of pending){
   const log=item.log;if(log.skipped){results.push(log);continue;}
   let result;
   try{
    const w=await store.workspace(id);
    ensure(w.active,403,'Workspace suspended');
    if(log.mode==='live')ensure(w.sms_enabled,403,'Live SMS access revoked');
    if(actor)ensure(await store.authenticate(actor.sessionToken),403,'Account access revoked');
    result=await providerSend(item.statement,item.effective);
   }catch(e){result={status:e.definitive||e instanceof HttpError?'failed':'unknown',error:e.message};}
   results.push(await finish(id,log,result));
  }
  return results;
 }
 app.post('/api/sms/send',scope,operator,writable,async(req,res)=>{
  const p=period(req.body.month),ids=req.body.tenantIds;ensure(p===monthNow()&&Array.isArray(ids)&&ids.length&&ids.length<=100&&req.body.confirm===true,400,'Select current-month tenants and confirm');
  res.json({results:await dispatch(req.workspace.id,{...req.user,sessionToken:authHeader(req)},[...new Set(ids)],p)});
 });
 app.post('/api/sms/test',scope,admin,writable,async(req,res)=>{
  const config=smsConfig(env);ensure(config.provider==='hashsms'&&config.mode==='test'&&config.ready&&req.body.confirm===true,400,'Configure HashSMS test mode and confirm');
  const id=req.workspace.id;
  const log=await work(req,'sms.test.reserve',d=>{
   ensure(!d.smsLogs.some(l=>l.mode==='test'&&Date.now()-Date.parse(l.createdAt)<60000),429,'Wait one minute before sending another test');
   const l={id:uuid(),name:'Configured test phone (••'+config.testPhoneLast4+')',month:monthNow(),mode:'test',provider:'hashsms',status:'sending',createdAt:new Date().toISOString()};d.smsLogs.unshift(l);return l;
  });
  let result;try{result=await providerTest(env);}catch(e){result={status:e.definitive?'failed':'unknown',error:e.message};}
  res.json(await finish(id,log,result));
 });
 app.post('/api/sms/history/:id/status',scope,operator,async(req,res)=>{
  const log=found(req.workspace.ledger.smsLogs,req.params.id,'Message not found');ensure(req.user.role==='admin'||log.mode!=='test',404,'Message not found');ensure(log.provider==='hashsms'&&log.providerId,404,'HashSMS message ID unavailable');
  if(terminal.includes(log.status))return res.json(log);
  ensure(canCheckDelivery(log),409,'Only live or test SMS with a provider reference can be checked');
  limit('sms-delivery:'+req.user.id,30);
  let report=null;
  try{report=await providerStatus(log.providerId,env);}catch{/* Keep last known status; the UI can retry without sending. */}
  res.json(await store.tx(async c=>{
   const w=await store.workspace(req.workspace.id,c,true),current=found(w.ledger.smsLogs,log.id,'Message not found');
   if(!terminal.includes(current.status)){
    applyDeliveryCheck(current,report);await c.query('UPDATE rentflow_workspaces SET ledger=$2 WHERE id=$1',[w.id,JSON.stringify(w.ledger)]);
   }
   return current;
  }));
 });
 app.put('/api/properties/:id/schedule',scope,operator,writable,async(req,res)=>{
  const day=Number(req.body.day),enabled=req.body.enabled===true;ensure(Number.isInteger(day)&&day>=1&&day<=28,400,'Choose days 1–28');
  res.json(await work(req,'property.schedule.update',(d,w)=>{const p=found(d.properties,req.params.id,'Property not found'),config=configFor(w,req.user,env);ensure(!enabled||(p.payment?.verified&&config.mode==='live'&&config.ready),400,'Automatic SMS needs confirmed payments and enabled live provider');p.schedule={enabled,day};return p.schedule;}));
 });
 app.post('/api/reset',(_req,res)=>fail(res,'Reset is disabled in multi-user mode',403));
 let ticking=false;
 async function scheduleTick(){
  if(ticking||env.SMS_SCHEDULE_ENABLED!=='true'||smsConfig(env).mode!=='live'||!smsConfig(env).ready)return;
  const date=localDate(),p=date.slice(0,7),day=Number(date.slice(8,10)),hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Africa/Nairobi'}).format(new Date()));
  if(hour<9)return;
  ticking=true;try{
   for(const row of await store.enabledWorkspaces()){
    const w=await store.workspace(row.id),d=w.ledger;
    const ids=d.tenants.filter(t=>{
     const property=d.properties.find(p=>p.id===t.propertyId);
     return !t.demo&&property?.schedule?.enabled&&day>=property.schedule.day&&property.payment?.verified&&kenyaPhone(t.phone)&&billedInvoice(d,t,p)&&!d.smsLogs.some(l=>l.tenantId===t.id&&l.month===p&&l.mode==='live');
    }).map(t=>t.id);
    for(let i=0;i<ids.length;i+=100)try{await dispatch(w.id,null,ids.slice(i,i+100),p,true);}catch{console.error('RentFlow schedule batch failed');}
   }
  }finally{ticking=false;}
 }
 app.use('/api',(_req,res)=>fail(res,'Not found',404));
 app.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  if(err.code==='23505')return fail(res,'Email or account already exists',409);
  if(err.code==='22P02')return fail(res,'Invalid record identifier',400);
  if(err instanceof HttpError)return fail(res,err.message,err.status);
  console.error('RentFlow request failed:',err.name);return fail(res,'Unable to complete request',500);
 });
 return {app,scheduleTick};
}

