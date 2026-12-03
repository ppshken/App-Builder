import {applicationCard,APPLICATION_CARD_COLUMNS,type ApplicationCardSettings} from './application-card';
import {applicationTable,validApplicationId} from './application-context';
import {appSettingsFromRow,PRIVATE_SETTINGS_COLUMNS,PUBLIC_SETTINGS_COLUMNS} from './app-settings-record';
import type {AuthUser} from './auth';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq,readSystemApplicationAccess} from './system-application-access';

async function settingsRow(session:DatabaseSession,appId:string,columns:string[]){
  const result=await session.execute({
    kind:'select',table:applicationTable(appId,'_app_settings'),columns,filters:[eq('id',1)],limit:1,
  });
  return result.rows[0];
}

export async function readSystemAppSettings(session:DatabaseSession,appId:string,publicOnly:boolean){
  const row=await settingsRow(session,appId,publicOnly?PUBLIC_SETTINGS_COLUMNS:PRIVATE_SETTINGS_COLUMNS);
  return appSettingsFromRow(row,publicOnly);
}

export async function findSystemPublicAppSettings(session:DatabaseSession,appId:string){
  if(!validApplicationId(appId))return null;
  const {rows}=await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',appId)],limit:1});
  return rows.length?readSystemAppSettings(session,appId,true):null;
}

export async function systemApplicationCard(session:DatabaseSession,app:{id:string;label:string;description:string;created_at:number},canManage:boolean){
  const settings=await settingsRow(session,app.id,APPLICATION_CARD_COLUMNS) as ApplicationCardSettings|undefined;
  return applicationCard(app,settings,canManage);
}

async function applicationRows(session:DatabaseSession){
  const {rows}=await session.execute({
    kind:'select',table:'_applications',columns:['id','label','description','created_at'],
    order:[{column:'created_at'},{column:'id'}],limit:201,
  });
  if(rows.length>200)throw new Error('Application catalogue exceeds safety limit');
  return rows.map(row=>{
    const id=String(row.id),createdAt=Number(row.created_at);
    if(!validApplicationId(id)||!Number.isSafeInteger(createdAt))throw new Error('Invalid application catalogue entry');
    return {id,label:String(row.label),description:String(row.description),created_at:createdAt};
  });
}

/** Internal name check. Reads every title without returning inaccessible apps to the caller. */
export async function systemApplicationNames(session:DatabaseSession){
  const names=[];
  for(const app of await applicationRows(session)){
    const settings=await settingsRow(session,app.id,['name']);
    names.push({id:app.id,label:String(settings?.name||app.label)});
  }
  return names;
}

export async function systemApplicationCatalog(session:DatabaseSession,user:AuthUser){
  const permissions=await readSystemApplicationAccess(session,user);
  const cards=[];
  for(const app of await applicationRows(session)){
    const {canUse,canManage}=permissions(app.id);
    if(!canUse)continue;
    cards.push(await systemApplicationCard(session,app,canManage));
  }
  return cards;
}
