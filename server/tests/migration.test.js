import test from 'node:test';
import assert from 'node:assert/strict';
import {validateLegacy} from '../import-legacy.js';
import {emptyLedger} from '../store.js';
const data=()=>({...emptyLedger(),properties:[{id:'p',name:'California',schedule:{enabled:true,day:1}}],tenants:[{id:'t',name:'Test Tenant',unit:'Shop 1',propertyId:'p',rent:10000,phone:'0700000000'}],invoices:[{id:'i',tenantId:'t',month:'December 2026',amount:10000,paid:5000}],payments:[{id:'r',invoiceId:'i',amount:5000}],smsLogs:[{id:'l',tenantId:'t',status:'accepted',provider:'hashsms'}]});
test('legacy migration preserves IDs and billing history but disables imported schedules',()=>{
 const old=data(),migrated=validateLegacy(old);assert.equal(migrated.properties[0].schedule.enabled,false);
 assert.equal(old.properties[0].schedule.enabled,true);assert.deepEqual(migrated.invoices,old.invoices);
 assert.deepEqual(migrated.smsLogs,old.smsLogs);assert.deepEqual(migrated.payments,old.payments);
});
test('legacy migration rejects broken ownership references and duplicate invoices',()=>{
 const a=data();a.tenants[0].propertyId='missing';assert.throws(()=>validateLegacy(a),/tenant/);
 const b=data();b.invoices.push({...b.invoices[0],id:'duplicate'});assert.throws(()=>validateLegacy(b),/duplicate invoice/);
 const c=data();c.payments[0].invoiceId='missing';assert.throws(()=>validateLegacy(c),/payment/);
});
