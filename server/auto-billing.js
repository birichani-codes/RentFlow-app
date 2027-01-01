import {monthNow,billedInvoice,createInvoice} from './billing.js';

const validMonth=value=>typeof value==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(value);

export function followingMonth(date=new Date()){
 const [year,month]=monthNow(date).split('-').map(Number);
 return `${year+(month===12?1:0)}-${String(month===12?1:month+1).padStart(2,'0')}`;
}

// Enabling (or re-enabling) affects the next billing month, never an existing month.
export function billingSchedule(property,enabled,date=new Date()){
 const old=property.billingSchedule||{};
 const startMonth=enabled&&(!old.enabled||!validMonth(old.startMonth))?followingMonth(date):old.startMonth||null;
 return {...old,enabled,startMonth};
}

export function billingDue(property,month){
 const s=property.billingSchedule;
 return s?.enabled===true&&validMonth(s.startMonth)&&validMonth(month)&&s.startMonth<=month&&(!validMonth(s.lastGeneratedMonth)||s.lastGeneratedMonth<month);
}

// One transaction per workspace, using the same row lock as manual billing and payments.
// No SMS calls, no historical backfill, no changes to existing invoices.
export async function runAutomaticBilling(store,date=new Date()){
 const month=monthNow(date),results=[];
 const rows=(await store.db.query(`SELECT id FROM rentflow_workspaces WHERE active AND EXISTS (
  SELECT 1 FROM jsonb_array_elements(ledger->'properties') AS p(value)
  WHERE p.value->'billingSchedule'->>'enabled'='true'
   AND p.value->'billingSchedule'->>'startMonth'<=$1
   AND COALESCE(p.value->'billingSchedule'->>'lastGeneratedMonth','')<$1
 )`,[month])).rows;
 for(const row of rows){
  try{
   const generated=await store.tx(async c=>{
    const w=await store.workspace(row.id,c,true);
    if(!w.active)return [];
    const d=w.ledger,summary=[];
    for(const p of d.properties.filter(p=>billingDue(p,month))){
     let count=0;
     for(const t of d.tenants.filter(t=>t.propertyId===p.id&&!t.demo)){
      if(!billedInvoice(d,t,month)){createInvoice(d,t,month);count++;}
     }
     p.billingSchedule={...p.billingSchedule,lastGeneratedMonth:month,lastGeneratedAt:date.toISOString(),lastGeneratedCount:count};
     summary.push({propertyId:p.id,month,count});
    }
    if(summary.length){
     await c.query('UPDATE rentflow_workspaces SET ledger=$2 WHERE id=$1',[row.id,JSON.stringify(d)]);
     for(const detail of summary)await store.audit(c,null,row.id,'billing.automatic.generate',detail);
    }
    return summary;
   });
   results.push(...generated);
  }catch(error){
   // One workspace failure must not prevent other workspaces from being billed.
   console.error('RentFlow automatic billing failed:',error.name);
   results.push({workspaceId:row.id,month,failed:true});
  }
 }
 return results;
}
