// One-time, private migration from the existing JSON ledger. Never overwrite a workspace.
import fs from 'node:fs/promises';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {uuid,email,name} from './auth.js';
import {postgres,migrate,Store,emptyLedger,ensure} from './store.js';
import {period,whole,kenyaPhone} from './billing.js';
export function validateLegacy(input){
 const d=emptyLedger();
 for(const key of Object.keys(d)){
  if(input[key]===undefined&&['smsLogs','maintenance'].includes(key))continue;
  ensure(Array.isArray(input[key]),400,'Missing or invalid '+key+' array');
  d[key]=structuredClone(input[key]);
 }
 const unique=(items,label)=>{const ids=new Set();for(const item of items){ensure(item&&typeof item.id==='string'&&item.id.length&& !ids.has(item.id),400,'Invalid or duplicate '+label+' ID');ids.add(item.id);}return ids;};
 const properties=unique(d.properties,'property'),tenants=unique(d.tenants,'tenant'),invoices=unique(d.invoices,'invoice');
 unique(d.payments,'payment');unique(d.smsLogs,'SMS');unique(d.maintenance,'maintenance');
 for(const p of d.properties){ensure(typeof p.name==='string'&&p.name.trim(),400,'Invalid property');if(p.schedule)p.schedule.enabled=false;}
 for(const t of d.tenants)ensure(properties.has(t.propertyId)&&typeof t.name==='string'&&typeof t.unit==='string'&&whole(t.rent)&&Number(t.rent)>0&&kenyaPhone(t.phone),400,'Invalid tenant or property reference');
 const pairs=new Set();for(const i of d.invoices){const month=period(i.month);const pair=i.tenantId+'|'+month;ensure(tenants.has(i.tenantId)&&month&&!pairs.has(pair)&&whole(i.amount)&&whole(i.paid)&&Number(i.paid)<=Number(i.amount),400,'Invalid or duplicate invoice');pairs.add(pair);}
 for(const p of d.payments)ensure(invoices.has(p.invoiceId)&&whole(p.amount)&&Number(p.amount)>0,400,'Invalid payment reference');
 for(const l of d.smsLogs)ensure(typeof l.status==='string'&&(!l.tenantId||tenants.has(l.tenantId)),400,'Invalid SMS record');
 for(const m of d.maintenance)ensure(tenants.has(m.tenantId)&&properties.has(m.propertyId),400,'Invalid maintenance reference');
 return d;
}
export async function importLegacy(store,workspaceId,input){
 const data=validateLegacy(input);
 return store.mutate(workspaceId,null,'legacy.import',d=>{
  ensure(Object.keys(emptyLedger()).every(key=>d[key].length===0),409,'Import requires a completely empty workspace');
  Object.assign(d,data);
  return Object.fromEntries(Object.keys(emptyLedger()).map(key=>[key,d[key].length]));
 });
}
// Explicit one-time startup cutover. Fail closed if the old ledger is unavailable.
// The audit marker and new workspace are written atomically; subsequent boots never reimport.
export async function bootstrapLegacy(store,env=process.env){
 if(env.RENTFLOW_IMPORT_EXISTING!=='true')return null;
 return store.tx(async c=>{
  await c.query('LOCK TABLE rentflow_workspaces IN SHARE ROW EXCLUSIVE MODE');
  const prior=(await c.query("SELECT workspace_id FROM rentflow_audit WHERE action='legacy.cutover' LIMIT 1")).rows[0];
  if(prior)return {workspaceId:prior.workspace_id,alreadyImported:true};
  const address=email(env.RENTFLOW_INITIAL_LANDLORD_EMAIL),label=name(env.RENTFLOW_INITIAL_LANDLORD_NAME||'IMARA Landlord'),organization=name(env.RENTFLOW_INITIAL_WORKSPACE_NAME||'IMARA Property Group');
  ensure(address&&label&&organization,503,'Configure initial landlord email and name before legacy cutover');
  ensure(!(await c.query('SELECT id FROM rentflow_users WHERE email=$1',[address])).rows.length,409,'Initial landlord email must be distinct and unused');
  ensure(!(await c.query('SELECT id FROM rentflow_workspaces LIMIT 1')).rows.length,409,'Automatic cutover requires an empty database; use the private manual importer for existing workspaces');
  const filename=env.RENTFLOW_IMPORT_FILE||env.DATA_FILE||fileURLToPath(new URL('./data/workspace.json',import.meta.url));
  let input;try{input=JSON.parse(await fs.readFile(filename,'utf8'));}catch{throw Error('Legacy ledger missing or unreadable; restore the private backup before activating multi-user mode');}
  const d=validateLegacy(input);
  const id=uuid(),counts=Object.fromEntries(Object.keys(emptyLedger()).map(key=>[key,d[key].length]));
  await c.query('INSERT INTO rentflow_workspaces(id,name,ledger,sms_enabled) VALUES($1,$2,$3,false)',[id,organization,JSON.stringify(d)]);
  await store.invite(c,{role:'landlord',address,label,workspaceId:id,actor:null});
  await store.audit(c,null,id,'legacy.cutover',counts);
  return {workspaceId:id,counts};
 });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const url=process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL;
 const filename=process.env.RENTFLOW_IMPORT_FILE,id=process.env.RENTFLOW_IMPORT_WORKSPACE_ID;
 if(!url||!filename||!id)throw Error('Set database URL, RENTFLOW_IMPORT_FILE and RENTFLOW_IMPORT_WORKSPACE_ID');
 const db=postgres(url);
 try{await migrate(db);const data=JSON.parse(await fs.readFile(filename,'utf8'));const result=await importLegacy(new Store(db),id,data);console.log('Imported counts:',result);}
 catch(e){console.error('Import failed:',e instanceof Error?e.message:'Unknown error');process.exitCode=1;}
 finally{await db.end();}
}
