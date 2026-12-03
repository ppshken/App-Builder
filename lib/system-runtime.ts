import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {systemDatabaseConfiguration} from './database-config';
import {openSystemFoundation} from './system-foundation-runtime';
import {createSystemAuthHttp} from './system-auth-http';
import {createSystemApplicationsHttp} from './system-applications-http';
import {directoryApplicationDeletionRecovery} from './system-deletion-recovery-store';
import {createSystemTableHttp} from './system-table-http';
import {createSystemFormHttp} from './system-form-http';
import {createSystemActionHttp} from './system-action-http';
import {createSystemBackupHttp} from './system-backup-http';
import {createSystemBuilderHttp} from './system-builder-http';
import {createSystemAdminHttp} from './system-admin-http';
import {createSystemCentralHttp} from './system-central-http';
import {createSystemExcelHttp} from './system-excel-http';
import {createSystemExternalPostgresHttp} from './system-external-postgres-http';
import {createSystemFilesHttp} from './system-files-http';
import {createSystemImagesHttp} from './system-images-http';
import {createSystemLegacyDataHttp} from './system-legacy-data-http';
import {createSystemPlatformHttp} from './system-platform-http';
import {createSystemReleaseHttp} from './system-release-http';
import {createSystemToolsHttp} from './system-tools-http';
import {SystemRequestIdentity} from './system-request-identity';
import {ensurePeriodicLogRetention} from './system-log-retention';
import type {UniversalDatabase} from './database-core';

export type SystemRuntime={
  database:UniversalDatabase;
  auth:ReturnType<typeof createSystemAuthHttp>;
  applications:ReturnType<typeof createSystemApplicationsHttp>;
  table:ReturnType<typeof createSystemTableHttp>;
  form:ReturnType<typeof createSystemFormHttp>;
  action:ReturnType<typeof createSystemActionHttp>;
  backups:ReturnType<typeof createSystemBackupHttp>;
  builder:ReturnType<typeof createSystemBuilderHttp>;
  admin:ReturnType<typeof createSystemAdminHttp>;
  central:ReturnType<typeof createSystemCentralHttp>;
  excel:ReturnType<typeof createSystemExcelHttp>;
  externalPostgres:ReturnType<typeof createSystemExternalPostgresHttp>;
  files:ReturnType<typeof createSystemFilesHttp>;
  images:ReturnType<typeof createSystemImagesHttp>;
  legacyData:ReturnType<typeof createSystemLegacyDataHttp>;
  platform:ReturnType<typeof createSystemPlatformHttp>;
  releases:ReturnType<typeof createSystemReleaseHttp>;
  tools:ReturnType<typeof createSystemToolsHttp>;
  identity:SystemRequestIdentity;
  close:()=>Promise<void>;
};

type SharedFoundation={database:UniversalDatabase;close:()=>Promise<void>};
const globalRuntime=globalThis as typeof globalThis & {__nocodeSystemFoundation?:Promise<SharedFoundation>};
let localRuntime:Promise<SystemRuntime>|undefined;

export function isUniversalPostgresRuntime(env:NodeJS.ProcessEnv=process.env){
  return (env.SYSTEM_DB_PROVIDER??'sqlite')==='postgresql';
}

function approvedHostsFromEnv(env:NodeJS.ProcessEnv){
  const hosts=(env.SYSTEM_DATABASE_APPROVED_HOSTS??'').split(',').map(item=>item.trim()).filter(Boolean);
  if(!hosts.length)throw new Error('SYSTEM_DATABASE_APPROVED_HOSTS is required for PostgreSQL');
  return hosts;
}

function certificateAuthorityFromEnv(env:NodeJS.ProcessEnv){
  if(env.SYSTEM_DATABASE_CA_FILE?.trim())return readFileSync(env.SYSTEM_DATABASE_CA_FILE.trim(),'utf8');
  if(env.SYSTEM_DATABASE_CA?.trim())return env.SYSTEM_DATABASE_CA.replace(/\\n/g,'\n');
  return undefined;
}

function assembleSystemRuntime(foundation:SharedFoundation,env:NodeJS.ProcessEnv):SystemRuntime{
  const {database,close}=foundation;
  const backupDir=env.SYSTEM_BACKUP_DIR?.trim(),backupKey=env.SYSTEM_BACKUP_KEY?.trim();
  const backupConfig=backupDir&&backupKey?{directory:resolve(backupDir),encryptionKey:backupKey}:undefined;
  const deletionRecovery=backupConfig?directoryApplicationDeletionRecovery(backupConfig.directory,backupConfig.encryptionKey):undefined;
  const externalHosts=(env.EXTERNAL_POSTGRES_APPROVED_HOSTS??env.SYSTEM_DATABASE_APPROVED_HOSTS??'').split(',').map(item=>item.trim()).filter(Boolean);
  const externalCa=certificateAuthorityFromEnv(env);
  return {
    database,
    auth:createSystemAuthHttp(database),
    applications:createSystemApplicationsHttp(database,{deletionRecovery}),
    table:createSystemTableHttp(database),
    form:createSystemFormHttp(database),
    action:createSystemActionHttp(database),
    backups:createSystemBackupHttp(database,backupConfig),
    builder:createSystemBuilderHttp(database),
    admin:createSystemAdminHttp(database),
    central:createSystemCentralHttp(database),
    excel:createSystemExcelHttp(database),
    externalPostgres:createSystemExternalPostgresHttp(database,{
      approvedHosts:externalHosts,
      certificateAuthority:externalCa,
      secretKey:backupConfig?.encryptionKey,
      profilesFile:backupConfig?resolve(backupConfig.directory,'external-postgres-profiles.json'):undefined,
    }),
    files:createSystemFilesHttp(database),
    images:createSystemImagesHttp(database),
    legacyData:createSystemLegacyDataHttp(database),
    platform:createSystemPlatformHttp(database,backupConfig),
    releases:createSystemReleaseHttp(database,backupConfig),
    tools:createSystemToolsHttp(database,backupConfig),
    identity:new SystemRequestIdentity(database),
    close,
  };
}

async function openSharedFoundation(env:NodeJS.ProcessEnv):Promise<SharedFoundation>{
  const config=systemDatabaseConfiguration(env);
  const foundation=await openSystemFoundation(env,{
    approvedHosts:config.provider==='postgresql'?approvedHostsFromEnv(env):[],
    certificateAuthority:config.provider==='postgresql'?certificateAuthorityFromEnv(env):undefined,
    postgresSchema:env.SYSTEM_DATABASE_SCHEMA?.trim()||'public',
  });
  ensurePeriodicLogRetention(foundation.database);
  return {database:foundation.database,close:foundation.close};
}

export async function openSystemRuntime(env:NodeJS.ProcessEnv=process.env):Promise<SystemRuntime>{
  return assembleSystemRuntime(await openSharedFoundation(env),env);
}

export function getSystemRuntime(env:NodeJS.ProcessEnv=process.env):Promise<SystemRuntime>{
  if(!localRuntime){
    if(!globalRuntime.__nocodeSystemFoundation){
      globalRuntime.__nocodeSystemFoundation=openSharedFoundation(env).catch(error=>{
        delete globalRuntime.__nocodeSystemFoundation;
        throw error;
      });
    }
    localRuntime=globalRuntime.__nocodeSystemFoundation.then(foundation=>assembleSystemRuntime(foundation,env)).catch(error=>{
      localRuntime=undefined;
      throw error;
    });
  }
  return localRuntime;
}

export async function resetSystemRuntime(){
  const pending=globalRuntime.__nocodeSystemFoundation;
  delete globalRuntime.__nocodeSystemFoundation;
  localRuntime=undefined;
  if(!pending)return;
  try{const foundation=await pending;await foundation.close();}catch{/* Ignore failed initialization during reset. */}
}
