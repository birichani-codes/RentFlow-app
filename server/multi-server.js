import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {postgres,migrate,Store} from './store.js';
import {createApp} from './multi-app.js';
import {bootstrapLegacy} from './import-legacy.js';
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
 const timer=setInterval(()=>scheduleTick().catch(()=>console.error('RentFlow schedule failed')),60000);timer.unref();
 const shutdown=()=>{clearInterval(timer);server.close(()=>db.end());};
 process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
 return server;
}
