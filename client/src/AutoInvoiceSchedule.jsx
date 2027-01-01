import React,{useEffect,useState} from 'react';
import {CalendarDays} from 'lucide-react';

function nextMonth(){
 const [year,month]=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'Africa/Nairobi'}).format(new Date()).split('-').map(Number);
 return `${year+(month===12?1:0)}-${String(month===12?1:month+1).padStart(2,'0')}`;
}
const monthLabel=month=>month?new Intl.DateTimeFormat('en-KE',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${month}-01T00:00:00Z`)):'—';

export default function AutoInvoiceSchedule({state,api,load,toast}){
 const [propertyId,setPropertyId]=useState(state.properties.find(p=>p.name==='California')?.id||state.properties[0]?.id||'');
 const [busy,setBusy]=useState(false);
 const property=state.properties.find(p=>p.id===propertyId);
 useEffect(()=>{if(!property)setPropertyId(state.properties[0]?.id||'')},[property,state.properties]);
 const schedule=property?.billingSchedule,enabled=schedule?.enabled===true;
 const first=enabled?schedule.startMonth:nextMonth();
 async function toggle(){
  if(!property||busy)return;
  if(!window.confirm(enabled?`Pause future automatic invoices for ${property.name}? Existing invoices stay unchanged.`:`Enable automatic monthly invoices for ${property.name} starting ${monthLabel(nextMonth())}? Existing invoices stay unchanged. No SMS will be sent by invoice generation.`))return;
  setBusy(true);
  try{await api(`/properties/${property.id}/billing-schedule`,{method:'PUT',body:JSON.stringify({enabled:!enabled})});await load();toast(enabled?'Automatic invoicing paused':'Automatic invoicing enabled');}catch(error){toast(error.message)}finally{setBusy(false)}
 }
 return <section className="panel auto-invoice-panel">
  <div className="panel-title"><div><h2>Automatic monthly invoices</h2><p>Generate rent on the 1st, due on the 5th of each month (Nairobi time). Existing invoices are preserved; test tenants are excluded.</p></div><span className={'role-tag '+(enabled?'green':'amber')}>{enabled?'Active':'Paused'}</span></div>
  <div className="sms-controls"><label className="form-field"><span>Property</span><select value={propertyId} onChange={e=>setPropertyId(e.target.value)}>{state.properties.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><button className={'button '+(enabled?'secondary':'primary')} disabled={busy||!property} onClick={toggle}><CalendarDays size={16}/>{enabled?'Pause automatic invoices':'Enable automatic invoices'}</button></div>
  {property&&<div className="auto-invoice-details"><div><small>{enabled?'First billing period':'First period if enabled'}</small><strong>{monthLabel(first)}</strong></div><div><small>Last automatic run</small><strong>{schedule?.lastGeneratedMonth?`${monthLabel(schedule.lastGeneratedMonth)} · ${schedule.lastGeneratedCount} created`:'Not yet run'}</strong></div><div><small>SMS sending</small><strong>Managed separately</strong></div></div>}
  <p className="sms-note">New invoices start with zero water charges; unpaid prior invoices stay in arrears. The scheduler catches up in the current month when the backend wakes. No payment or SMS is initiated by this feature.</p>
 </section>;
}
