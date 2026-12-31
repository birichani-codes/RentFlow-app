import pg from 'pg';
import fs from 'node:fs/promises';
import {uuid,secret,digest,hashPassword,checkPassword,email,name,publicUser} from './auth.js';
const {Pool}=pg;
export const emptyLedger=()=>({properties:[],tenants:[],invoices:[],payments:[],activities:[],smsLogs:[],maintenance:[]});
export function ledger(value){
 const result={...emptyLedger(),...value};
 for(const key of Object.keys(emptyLedger()))if(!Array.isArray(result[key]))throw new Error('Invalid ledger');
 return result;
}
export class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
export const ensure=(condition,status,message)=>{if(!condition)throw new HttpError(status,message);};
const migrationPath=new URL('./migrations/001_multi_user.sql',import.meta.url);
export async function migrate(db){
 // Separate statements allow both a direct Postgres connection and embedded test adapter.
 const sql=await fs.readFile(migrationPath,'utf8');
 const client=await db.connect();
 try{await client.query('BEGIN');for(const statement of sql.split(';').map(s=>s.trim()).filter(Boolean))await client.query(statement);await client.query('COMMIT');}
 catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
export function postgres(url){return new Pool({connectionString:url,max:5,connectionTimeoutMillis:15000,idleTimeoutMillis:30000});}
export class Store{
 constructor(db){this.db=db;}
 async tx(fn){const c=await this.db.connect();try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
 async audit(c,actor,workspace,action,detail={}){await c.query('INSERT INTO rentflow_audit(id,actor_id,workspace_id,action,detail) VALUES($1,$2,$3,$4,$5)',[uuid(),actor?.id||null,workspace||null,action,JSON.stringify(detail)]);}
 async bootstrap(env){
  const existing=(await this.db.query("SELECT id FROM rentflow_users WHERE role='admin'")).rows[0];if(existing)return;
  const address=email(env.ADMIN_EMAIL),label=name(env.ADMIN_NAME||'System Administrator');
  ensure(address&&label&&typeof env.ADMIN_PASSWORD==='string'&&env.ADMIN_PASSWORD.length>=16,503,'Configure ADMIN_EMAIL and a 16+ character ADMIN_PASSWORD for first setup');
  const hash=await hashPassword(env.ADMIN_PASSWORD);
  await this.db.query("INSERT INTO rentflow_users(id,email,name,role,status,password_hash) VALUES($1,$2,$3,'admin','active',$4) ON CONFLICT DO NOTHING",[uuid(),address,label,hash]);
  ensure((await this.db.query("SELECT id FROM rentflow_users WHERE role='admin'")).rows.length,503,'Administrator bootstrap failed');
 }
 async userByEmail(address){return (await this.db.query('SELECT u.*,w.active AS workspace_active FROM rentflow_users u LEFT JOIN rentflow_workspaces w ON w.id=u.workspace_id WHERE u.email=$1',[address])).rows[0];}
 async login(address,password){
  const u=await this.userByEmail(address);
  const valid=await checkPassword(password,u?.password_hash);
  ensure(valid&&u.enabled&&u.status==='active'&&(u.role==='admin'||u.workspace_active),401,'Invalid email or password, or account unavailable');
  return this.tx(async c=>{
   const locked=(await c.query('SELECT u.*,w.active AS workspace_active FROM rentflow_users u LEFT JOIN rentflow_workspaces w ON w.id=u.workspace_id WHERE u.id=$1 FOR UPDATE OF u',[u.id])).rows[0];
   ensure(locked?.enabled&&locked.status==='active'&&(locked.role==='admin'||locked.workspace_active),401,'Account unavailable');
   return this.newSession(c,locked);
  });
 }
 async newSession(c,u){
  const token=secret();await c.query('INSERT INTO rentflow_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'8 hours\')',[digest(token),u.id]);
  return {token,user:publicUser(u)};
 }
 async authenticate(token){
  if(typeof token!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(token))return null;
  const u=(await this.db.query("SELECT u.*,w.active AS workspace_active FROM rentflow_sessions s JOIN rentflow_users u ON u.id=s.user_id LEFT JOIN rentflow_workspaces w ON w.id=u.workspace_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.enabled AND u.status='active' AND (u.role='admin' OR w.active)",[digest(token)])).rows[0];
  return u||null;
 }
 async logout(token){await this.db.query('DELETE FROM rentflow_sessions WHERE token_hash=$1',[digest(token)]);}
 async activate(token,password){
  ensure(typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token),400,'Invitation is invalid or expired');
  const hash=await hashPassword(password);
  return this.tx(async c=>{
   const u=(await c.query("UPDATE rentflow_users SET status='active',password_hash=$2,invite_hash=NULL,invite_expires=NULL WHERE invite_hash=$1 AND invite_expires>now() AND status='invited' AND enabled AND EXISTS(SELECT 1 FROM rentflow_workspaces w WHERE w.id=workspace_id AND w.active) RETURNING *",[digest(token),hash])).rows[0];
   ensure(u,400,'Invitation is invalid, expired or suspended');
   await this.audit(c,u,u.workspace_id,'account.activate',{role:u.role});
   return this.newSession(c,u);
  });
 }
 async workspace(id,c=this.db,lock=false){
  ensure(typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),404,'Workspace not found');
  const w=(await c.query('SELECT * FROM rentflow_workspaces WHERE id=$1'+(lock?' FOR UPDATE':''),[id])).rows[0];
  ensure(w,404,'Workspace not found');w.ledger=ledger(w.ledger);w.ledger.brandName=w.name;return w;
 }
 async mutate(id,actor,action,fn){
  return this.tx(async c=>{
   const w=await this.workspace(id,c,true);
   ensure(w.active,403,'Workspace is suspended');
   if(actor&&actor.role!=='admin'){
    const u=(await c.query('SELECT enabled,workspace_id FROM rentflow_users WHERE id=$1',[actor.id])).rows[0];
    ensure(u?.enabled&&u.workspace_id===id,403,'Access denied');
   }
   const result=await fn(w.ledger,w,c);
   await c.query('UPDATE rentflow_workspaces SET ledger=$2 WHERE id=$1',[id,JSON.stringify(w.ledger)]);
   await this.audit(c,actor,id,action);
   return result;
  });
 }
 async invite(c,{role,address,label,workspaceId,tenantId=null,actor}){
  const token=secret(),id=uuid();
  const u=(await c.query("INSERT INTO rentflow_users(id,email,name,role,workspace_id,tenant_id,status,invite_hash,invite_expires) VALUES($1,$2,$3,$4,$5,$6,'invited',$7,now()+interval '24 hours') RETURNING id,email,name,role,workspace_id,tenant_id,status,enabled,invite_expires",[id,address,label,role,workspaceId,tenantId,digest(token)])).rows[0];
  await this.audit(c,actor,workspaceId,'account.invite',{role,userId:id});
  return {user:publicUser(u),inviteToken:token,expiresAt:u.invite_expires};
 }
 async createLandlord(actor,{organization,address,label}){
  return this.tx(async c=>{
   const id=uuid();await c.query('INSERT INTO rentflow_workspaces(id,name) VALUES($1,$2)',[id,organization]);
   return {...await this.invite(c,{role:'landlord',address,label,workspaceId:id,actor}),workspaceId:id};
  });
 }
 async renewInvite(actor,workspaceId,userId,role){
  return this.tx(async c=>{
   const w=await this.workspace(workspaceId,c,true);ensure(w.active,403,'Workspace is suspended');
   const token=secret(),u=(await c.query("UPDATE rentflow_users SET invite_hash=$4,invite_expires=now()+interval '24 hours' WHERE id=$1 AND workspace_id=$2 AND role=$3 AND status='invited' AND enabled RETURNING id,email,name,role,workspace_id,tenant_id,invite_expires",[userId,workspaceId,role,digest(token)])).rows[0];
   ensure(u,404,'Pending invitation not found');await this.audit(c,actor,workspaceId,'account.invite.renew',{userId});return{user:publicUser(u),inviteToken:token,expiresAt:u.invite_expires};
  });
 }
 async setWorkspace(actor,id,{active,smsEnabled}){
  return this.tx(async c=>{
   const w=await this.workspace(id,c,true);
   const enabled=typeof active==='boolean'?active:w.active, sms=typeof smsEnabled==='boolean'?smsEnabled:w.sms_enabled;
   await c.query('UPDATE rentflow_workspaces SET active=$2,sms_enabled=$3 WHERE id=$1',[id,enabled,sms]);
   if(!enabled)await c.query('DELETE FROM rentflow_sessions WHERE user_id IN (SELECT id FROM rentflow_users WHERE workspace_id=$1)',[id]);
   await this.audit(c,actor,id,'workspace.status',{active:enabled,smsEnabled:sms});return{active:enabled,smsEnabled:sms};
  });
 }
 async setTenantAccess(actor,id,userId,enabled){
  return this.mutate(id,actor,'account.tenant.status',async(_,w,c)=>{
   const u=(await c.query("UPDATE rentflow_users SET enabled=$3 WHERE id=$1 AND workspace_id=$2 AND role='tenant' RETURNING id,enabled",[userId,id,enabled])).rows[0];ensure(u,404,'Tenant account not found');
   if(!enabled)await c.query('DELETE FROM rentflow_sessions WHERE user_id=$1',[userId]);return u;
  });
 }
 async tenantAccounts(id){
  return (await this.db.query("SELECT id,name,email,tenant_id AS \"tenantId\",status,enabled,invite_expires AS \"expiresAt\" FROM rentflow_users WHERE workspace_id=$1 AND role='tenant' ORDER BY created_at",[id])).rows;
 }
 async overview(){
  const rows=(await this.db.query("SELECT w.id,w.name,w.active,w.sms_enabled AS \"smsEnabled\",w.created_at AS \"createdAt\",u.id AS \"landlordId\",u.name AS landlord,u.email,u.status,w.ledger FROM rentflow_workspaces w LEFT JOIN rentflow_users u ON u.workspace_id=w.id AND u.role='landlord' ORDER BY w.created_at DESC")).rows;
  return rows.map(({ledger:l,...w})=>{const d=ledger(l);return {...w,properties:d.properties.length,tenants:d.tenants.length,invoices:d.invoices.length,outstanding:d.invoices.reduce((n,i)=>n+Math.max(0,Number(i.amount)-Number(i.paid)),0),collected:d.payments.reduce((n,p)=>n+Number(p.amount),0),smsCost:d.smsLogs.reduce((n,l)=>n+(typeof l.cost==='number'?l.cost:0),0),maintenance:d.maintenance.filter(m=>m.status!=='resolved').length};});
 }
 async recentAudit(){return (await this.db.query('SELECT a.id,a.action,a.detail,a.created_at AS "createdAt",u.name AS actor,w.name AS workspace FROM rentflow_audit a LEFT JOIN rentflow_users u ON u.id=a.actor_id LEFT JOIN rentflow_workspaces w ON w.id=a.workspace_id ORDER BY a.created_at DESC LIMIT 50')).rows;}
 async enabledWorkspaces(){return (await this.db.query('SELECT id FROM rentflow_workspaces WHERE active AND sms_enabled')).rows;}
}
