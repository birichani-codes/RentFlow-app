import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {postgres,migrate,Store} from './store.js';
import {createApp} from './multi-app.js';
import {bootstrapLegacy} from './import-legacy.js';
import {runAutomaticBilling} from './auto-billing.js';
export async function start(){
 const db=postgres(process.env.DATABASE_URL);
 // Migration uses the direct URL where supplied and an idempotent schema file.
 const direct=process.env.DATABASE_URL_UNPOOLED?postgres(process.env.DATABASE_URL_UNPOOLED):db;
 try{await migrate(direct);}finally{if(direct!==db)await direct.end();}
 const store=new Store(db);await store.bootstrap(process.env);
 const imported=await bootstrapLegacy(store);
 if(imported&&!imported.alreadyImported)console.log('Legacy ledger migrated; counts:',imported.counts);
 const {app,scheduleTick}=createApp(store);
 const dist=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../client/dist');
 if(fs.existsSync(dist)){app.use(express.static(dist));app.get('/{*path}',(_,res)=>res.sendFile(path.join(dist,'index.html')));}
 const server=app.listen(process.env.PORT||4000,()=>console.log('RentFlow multi-user API running'));
 // Run on startup for cold starts, then periodically while the backend is awake.
 // Keep the billing worker independent from SMS settings; SMS still has its own gates.
 let billingRunning=false;
 const bill=async()=>{if(billingRunning)return;billingRunning=true;try{await runAutomaticBilling(store);}catch{console.error('RentFlow billing worker failed');}finally{billingRunning=false;}};
 void bill();
 const billingTimer=setInterval(bill,5*60000);billingTimer.unref();
 const timer=setInterval(()=>scheduleTick().catch(()=>console.error('RentFlow schedule failed')),60000);timer.unref();
 const shutdown=()=>{clearInterval(timer);clearInterval(billingTimer);server.close(()=>db.end());};
 process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
 return server;
}
