// One-time, private migration from the existing JSON ledger. Never overwrite a workspace.
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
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
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const url=process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL;
 const filename=process.env.RENTFLOW_IMPORT_FILE,id=process.env.RENTFLOW_IMPORT_WORKSPACE_ID;
 if(!url||!filename||!id)throw Error('Set database URL, RENTFLOW_IMPORT_FILE and RENTFLOW_IMPORT_WORKSPACE_ID');
 const db=postgres(url);
 try{await migrate(db);const data=JSON.parse(await fs.readFile(filename,'utf8'));const result=await importLegacy(new Store(db),id,data);console.log('Imported counts:',result);}
 catch(e){console.error('Import failed:',e instanceof Error?e.message:'Unknown error');process.exitCode=1;}
 finally{await db.end();}
}
