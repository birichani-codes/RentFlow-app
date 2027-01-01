import React,{useCallback,useEffect,useRef,useState} from 'react';
import {MessageSquare,CheckCircle2,Clock,AlertCircle,Wallet,RefreshCw,ChevronLeft,ChevronRight,ShieldCheck,HelpCircle} from 'lucide-react';

const money=v=>typeof v==='number'?'KSh '+v.toLocaleString('en-KE',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
const number=v=>typeof v==='number'?v.toLocaleString('en-KE'):'—';
const date=v=>v&&!Number.isNaN(Date.parse(v))?new Date(v).toLocaleString('en-KE',{timeZone:'Africa/Nairobi',dateStyle:'medium',timeStyle:'short'}):'—';
const labels={delivered:'Delivered',accepted:'Sent · awaiting report',submitted:'Queued',buffered:'Buffered',sending:'Sending',failed:'Send failed','failed-delivery':'Delivery failed',rejected:'Rejected',unknown:'Unconfirmed',preview:'Preview','sandbox-accepted':'Sandbox accepted'};
const provider=v=>v==='hashsms'?'HashSMS':v==='africastalking'?'Africa’s Talking':v;
const displayStatus=row=>row.providerStatus==='blacklisted'?'Blocked sender':row.providerStatus==='expired'?'Expired':labels[row.status]||'Unconfirmed';
const monthLabel=v=>new Date(v+'-01T12:00:00Z').toLocaleDateString('en-KE',{month:'long',year:'numeric'});
function Metric({icon:Icon,label,value,note,tone}){
 return <div className={'sms-monitor-metric '+tone}><span className="sms-monitor-icon"><Icon size={19}/></span><span>{label}</span><strong>{value}</strong><small>{note}</small></div>;
}
export default function SmsMonitor({api,platform=false,administrator=false}){
 const [filters,setFilters]=useState({month:'',mode:'real',status:'',workspace:'',page:1});
 const [result,setResult]=useState(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const sequence=useRef(0),mounted=useRef(true);
 const update=(key,value)=>setFilters(f=>({...f,[key]:value,...(key==='page'?{}:{page:1})}));
 const refresh=useCallback(async()=>{
  const id=++sequence.current;setLoading(true);setError('');
  try{
   const params=new URLSearchParams(Object.entries(filters).filter(([,v])=>v!==''));
   const data=await api((platform?'/admin/sms/monitor':'/sms/monitor')+'?'+params);
   if(id===sequence.current&&mounted.current)setResult(data);
  }catch(e){if(id===sequence.current&&mounted.current)setError(e.message)}
  finally{if(id===sequence.current&&mounted.current)setLoading(false)}
 },[api,platform,filters]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;sequence.current++}},[]);
 useEffect(()=>{refresh()},[refresh]);
 async function check(rows){
  if(busy||!rows.length)return;
  setBusy(true);setNotice('');setError('');
  let checked=0,unavailable=0;
  // Only existing references are queried. No send endpoint is invoked.
  try{
   for(let i=0;i<rows.length;i+=3){
    const responses=await Promise.allSettled(rows.slice(i,i+3).map(r=>api('/sms/history/'+encodeURIComponent(r.id)+'/status',{method:'POST',body:'{}',...(platform?{headers:{'X-Workspace-Id':r.workspaceId}}:{})})));
    for(const r of responses)if(r.status==='fulfilled'&&!r.value.checkError)checked++;else unavailable++;
   }
   if(mounted.current){setNotice(checked+' delivery check'+(checked===1?'':'s')+' completed'+(unavailable?' · '+unavailable+' unavailable, previous states preserved':'')+'. No SMS sent.');await refresh()}
  }finally{if(mounted.current)setBusy(false)}
 }
 const s=result?.summary,w=result?.wallet,rows=result?.rows||[],checkable=rows.filter(l=>l.canCheck).slice(0,10);
 const disabled=loading||busy;
 const categories=s?[['delivered',s.delivered,'Delivered'],['pending',s.pending,'Pending'],['failed',s.failed,'Failed'],['unknown',s.unknown,'Unconfirmed']]:[];
 return <div className="sms-monitor">
  <section className="sms-monitor-head role-panel">
   <div><h2>Delivery overview</h2><p>Real SMS attempts and carrier reports. Preview and sandbox activity is kept separate.</p></div>
   <div className="sms-monitor-actions"><button className="button secondary" disabled={disabled} onClick={refresh}><RefreshCw size={16}/> {loading?'Refreshing…':'Refresh data'}</button><button className="button primary" disabled={disabled||!checkable.length} onClick={()=>check(checkable)}><ShieldCheck size={16}/> {busy?'Checking…':'Check visible pending'}{checkable.length?' ('+checkable.length+')':''}</button></div>
  </section>
  {error&&<p role="alert" className="role-error">{error}</p>}
  {notice&&<p role="status" className="sms-monitor-notice">{notice}</p>}
  <div className="sms-monitor-filters role-panel">
   {platform&&<label className="form-field"><span>Workspace</span><select aria-label="Workspace" disabled={disabled} value={filters.workspace} onChange={e=>update('workspace',e.target.value)}><option value="">All workspaces</option>{result?.workspaces?.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
   <label className="form-field"><span>Billing month</span><select aria-label="Billing month" disabled={disabled} value={filters.month} onChange={e=>update('month',e.target.value)}><option value="">All months</option>{[...new Set([...(result?.months||[]),filters.month].filter(Boolean))].sort().reverse().map(m=><option key={m} value={m}>{monthLabel(m)}</option>)}</select></label>
   <label className="form-field"><span>Message type</span><select aria-label="Message type" disabled={disabled} value={filters.mode} onChange={e=>update('mode',e.target.value)}><option value="real">{administrator?"Real SMS (test + live)":"Real SMS"}</option><option value="live">Live tenant SMS</option>{administrator&&<option value="test">Connection tests</option>}<option value="simulation">Preview / sandbox</option><option value="all">All activity</option></select></label>
   <label className="form-field"><span>Delivery status</span><select aria-label="Delivery status" disabled={disabled} value={filters.status} onChange={e=>update('status',e.target.value)}><option value="">All statuses</option><option value="delivered">Delivered</option><option value="pending">Pending</option><option value="failed">Failed</option><option value="unknown">Unconfirmed</option><option value="simulation">Simulation</option></select></label>
  </div>
  {s?<><div className="sms-monitor-metrics">
   <Metric icon={MessageSquare} label="Real attempts" value={number(s.attempts)} note={number(s.simulations)+' simulations in selection'} tone="neutral"/>
   <Metric icon={CheckCircle2} label="Delivered" value={number(s.delivered)} note="Carrier confirmed" tone="delivered"/>
   <Metric icon={Clock} label="Pending" value={number(s.pending)} note="Queued, sending or sent" tone="pending"/>
   <Metric icon={AlertCircle} label="Failed" value={number(s.failed)} note="Rejected or failed" tone="failed"/>
   <Metric icon={HelpCircle} label="Unconfirmed" value={number(s.unknown)} note="Outcome not known" tone="unknown"/>
  </div>
  <div className="sms-monitor-summary">
   <section className="role-panel sms-monitor-breakdown"><div className="role-panel-header"><div><h2>Delivery breakdown</h2><p>{s.attempts?Math.round(s.delivered/s.attempts*100)+'% confirmed delivered':'No real attempts in this selection'}</p></div></div>
    <div className="sms-delivery-bar" aria-label={categories.map(([,n,label])=>label+': '+n).join(', ')}>{categories.map(([k,n])=>n>0&&<span key={k} className={k} style={{flex:n}}/>)}</div>
    <div className="sms-delivery-legend">{categories.map(([k,n,label])=><div key={k}><i className={k}/><span>{label}</span><strong>{number(n)}</strong></div>)}</div>
   </section>
   <section className="role-panel sms-monitor-spend"><div className="role-panel-header"><div><h2>Recorded SMS cost</h2><p>Known charges for this selection</p></div><Wallet size={21}/></div><strong>{money(s.knownCost)}</strong><dl><div><dt>Known SMS units</dt><dd>{number(s.units)}</dd></div><div><dt>Attempts with unknown cost</dt><dd>{number(s.unknownCost)}</dd></div><div><dt>Provider-marked refunds</dt><dd>{number(s.refunded)}</dd></div></dl><small>Gross recorded charges; not a wallet statement.</small></section>
   {administrator&&<section className="role-panel sms-monitor-wallet"><div className="role-panel-header"><div><h2>HashSMS wallet</h2><p>Shared provider account · administrators only</p></div><Wallet size={21}/></div>{w?.state==='available'?<><strong>{w.kind==='units'?number(w.units)+' units':money(w.balance)}</strong><dl><div><dt>SMS units available</dt><dd>{number(w.units)}</dd></div><div><dt>Rate / unit</dt><dd>{money(w.rate)}</dd></div></dl><small>Retrieved {date(w.checkedAt)} EAT</small></>:<><strong>Unavailable</strong><p>{w?.state==='not-configured'?'HashSMS is not configured.':w?.message||'Wallet balance not available.'}</p><small>Recorded costs remain visible. No estimated balance is shown.</small></>}</section>}
  </div></>:<section className="role-panel" aria-live="polite">{loading?'Loading delivery data…':'Delivery data unavailable. Refresh to retry.'}</section>}
  <section className="role-panel sms-monitor-history"><div className="role-panel-header"><div><h2>Message history</h2><p>Check delivery without resending. A sent message is not proof of handset delivery.</p></div><span className="sms-monitor-count">{result?number(result.total)+(result.total===1?' record':' records'):'—'}</span></div>
   <div className="table-scroll"><table><thead><tr><th>Recipient</th>{platform&&<th>Workspace</th>}<th>Month / type</th><th>Delivery</th><th>Cost / units</th><th>Sent / checked (EAT)</th><th>Action</th></tr></thead><tbody>{rows.map(r=><tr key={(r.workspaceId||'private')+r.id}><td><strong>{r.name}</strong>{r.property&&<small className="sms-unit">{r.property}{r.unit?' · '+r.unit:''}</small>}<small className="sms-unit">{provider(r.provider)}</small></td>{platform&&<td>{r.workspaceName}</td>}<td>{r.month||'—'}<small className="sms-unit">{r.mode}</small></td><td><span className={'sms-state '+r.bucket}>{displayStatus(r)}</span>{r.refunded&&<small className="sms-unit">Refund marked by provider</small>}{r.checkError&&<small className="sms-monitor-check-error">{r.checkError}</small>}{r.error&&<small className="sms-unit">{r.error}</small>}</td><td>{money(r.cost)}<small className="sms-unit">{r.units==null?'Units unknown':number(r.units)+' unit(s)'}</small></td><td>{date(r.createdAt)}<small className="sms-unit">Checked: {date(r.lastCheckedAt)}</small>{r.deliveryAt&&<small className="sms-unit">Final status recorded: {date(r.deliveryAt)}</small>}</td><td>{r.canCheck?<button className="button secondary sms-check-button" disabled={disabled} onClick={()=>check([r])}>Check delivery</button>:<span className="sms-unit">{r.bucket==='pending'||r.bucket==='unknown'?'No check available':'—'}</span>}{r.providerId&&<details className="sms-provider-reference"><summary>Provider ID</summary><code>{r.providerId}</code></details>}</td></tr>)}</tbody></table></div>
   {!rows.length&&!loading&&<p className="role-empty">No messages match these filters.</p>}
   {result&&<div className="sms-monitor-pagination"><span>Page {result.page} of {result.pages}</span><div><button className="button secondary" disabled={disabled||result.page<=1} onClick={()=>update('page',result.page-1)} aria-label="Previous page"><ChevronLeft size={16}/></button><button className="button secondary" disabled={disabled||result.page>=result.pages} onClick={()=>update('page',result.page+1)} aria-label="Next page"><ChevronRight size={16}/></button></div></div>}
  </section>
 </div>;
}
