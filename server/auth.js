import crypto from 'node:crypto';
import { promisify } from 'node:util';
const scrypt=promisify(crypto.scrypt);
export const uuid=()=>crypto.randomUUID();
export const secret=()=>crypto.randomBytes(32).toString('base64url');
export const digest=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
export const safeEqual=(a,b)=>crypto.timingSafeEqual(Buffer.from(digest(a),'hex'),Buffer.from(digest(b),'hex'));
export function email(value){
 const result=typeof value==='string'?value.trim().toLowerCase():'';
 return result.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)?result:null;
}
export function name(value){return typeof value==='string'&&value.trim().length>0&&value.trim().length<=100?value.trim():null;}
export function validPassword(value){return typeof value==='string'&&value.length>=12&&value.length<=128;}
export async function hashPassword(value){
 if(!validPassword(value))throw new Error('Use a password of 12–128 characters');
 const salt=crypto.randomBytes(16).toString('hex'),key=await scrypt(value,salt,64);
 return 'scrypt$'+salt+'$'+key.toString('hex');
}
export async function checkPassword(value,hash){
 if(typeof value!=='string'||value.length>128)return false;
 const [scheme,salt,key]=String(hash||'').split('$');
 const valid=scheme==='scrypt'&&/^[0-9a-f]{32}$/.test(salt||'')&&/^[0-9a-f]{128}$/.test(key||'');
 const provided=await scrypt(value,valid?salt:'00000000000000000000000000000000',64);
 return valid&&crypto.timingSafeEqual(provided,Buffer.from(key,'hex'));
}
export const publicUser=u=>({id:u.id,email:u.email,name:u.name,role:u.role,workspaceId:u.workspace_id,tenantId:u.tenant_id});
