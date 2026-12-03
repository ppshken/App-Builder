import {applicationTable,validApplicationId,type ApplicationScope} from './application-context';
import {DATASET_GRANT_COLUMNS,datasetGrantAccess,limitSharedDatasetAccess,ownedDatasetAccess} from './application-dataset-access';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import type {TableAccess} from './access';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq,readSystemApplicationAccess} from './system-application-access';
import {systemMetadataRows} from './system-metadata-reader';

export async function assertSystemApplicationAccess(session:DatabaseSession,user:AuthUser,id:string){
  const denied=()=>new AuthError('ไม่พบแอปหรือไม่มีสิทธิ์เข้าใช้งาน',403);
  if(typeof id!=='string'||!validApplicationId(id))throw denied();
  const app=await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',id)],limit:1});
  if(!app.rows.length||!(await readSystemApplicationAccess(session,user,id))(id).canUse)throw denied();
}

/** Checks the live application catalogue before resolving dataset ceilings. */
export async function systemApplicationScope(session:DatabaseSession,user:AuthUser,id:string):Promise<ApplicationScope>{
  await assertSystemApplicationAccess(session,user,id);
  const datasets:Record<string,TableAccess>=Object.create(null);
  const owned=await systemMetadataRows(session,'_tables',['name','source_kind'],[eq('owner_app_id',id)],['name']);
  for(const table of owned)datasets[String(table.name)]=ownedDatasetAccess(table.source_kind);
  const grants=await systemMetadataRows(session,'_application_datasets',['table_name',...DATASET_GRANT_COLUMNS],[eq('app_id',id)],['table_name']);
  for(const grant of grants)datasets[String(grant.table_name)]=datasetGrantAccess(grant);

  const overlays=applicationTable(id,'_table_overlays');
  if(Number((await session.execute({kind:'tableExists',table:overlays})).rows[0]?.count)>0){
    const linked=await systemMetadataRows(session,overlays,['table_name'],[],['table_name']);
    const names=linked.map(row=>String(row.table_name)).filter(name=>Object.hasOwn(datasets,name));
    if(names.length){
      const shares=await systemMetadataRows(session,'_table_shares',['table_name',...DATASET_GRANT_COLUMNS],[eq('target_app_id',id)],['table_name']);
      const byTable=new Map(shares.map(row=>[String(row.table_name),row]));
      for(const name of names)limitSharedDatasetAccess(datasets[name],byTable.get(name));
    }
  }
  return {id,datasets};
}
