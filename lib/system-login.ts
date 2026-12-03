import type {UniversalDatabase} from './database-core';
import {executeLogin, type LoginAccount} from './auth-login-core';
import {AUTH_ATTEMPT_WINDOW, assertAttemptAllowed, authAttemptScopes, tokenHash} from './auth-attempt-policy';
import {verifyPassword} from './password';
import {SystemSessionRepository} from './system-session-repository';
import {SystemUsageRepository} from './system-usage-repository';

/** Login and its history use the same explicitly selected system database. */
export function createSystemLogin(database:UniversalDatabase) {
  const sessions=new SystemSessionRepository(database);
  const usage=new SystemUsageRepository(database);
  return (input:Record<string,unknown>)=>executeLogin(input,{
    find:identifier=>findLoginAccount(database,identifier),
    throttle:identifier=>countSystemAuthAttempt(database,identifier),
    record:({id,name},event)=>usage.recordLogin({id,name},event),
    clearAttempt:async identifier=>{
      await database.execute({kind:'delete',table:'_auth_attempts',filters:[{column:'scope',operator:'eq',value:tokenHash(identifier)}]});
    },
    createSession:async user=>({...await sessions.create(user.id),user}),
  },verifyPassword);
}

async function findLoginAccount(database:UniversalDatabase,identifier:string):Promise<LoginAccount|undefined> {
  const {rows}=await database.execute({
    kind:'select',table:'_users',
    columns:['id','name','email','role','active','username','nickname','department','password_hash'],
    anyOf:['username','email'].map(column=>[
      {column,operator:'ne',value:''},
      {column,operator:'asciiEq',value:identifier},
    ]),
    limit:2,
  });
  // Legacy imports can contain ambiguous cross-field identifiers. Fail closed.
  if(rows.length!==1)return undefined;
  const row=rows[0],id=Number(row.id);
  if(!Number.isSafeInteger(id)||id<1)throw new Error('Invalid login account id');
  return {
    id,name:String(row.name),email:String(row.email??''),role:String(row.role),
    active:Number(row.active),password_hash:String(row.password_hash),
    username:String(row.username??''),nickname:String(row.nickname??''),department:String(row.department??''),
  };
}

export async function countSystemAuthAttempt(database:UniversalDatabase,identifier:string) {
  await database.transaction(async session=>{
    await session.execute({kind:'authAttemptLock'});
    const now=Date.now();
    await session.execute({kind:'delete',table:'_auth_attempts',filters:[{column:'expires_at',operator:'lte',value:now}]});
    for(const [scope,limit] of authAttemptScopes(identifier)){
      const filters=[{column:'scope',operator:'eq' as const,value:scope}];
      const {rows}=await session.execute({kind:'select',table:'_auth_attempts',columns:['count'],filters,limit:1});
      const previous=rows[0],count=Number(previous?.count??0);
      assertAttemptAllowed(count,limit);
      if(previous)await session.execute({kind:'update',table:'_auth_attempts',values:{count:count+1},filters});
      else await session.execute({kind:'insert',table:'_auth_attempts',values:{scope,count:1,expires_at:now+AUTH_ATTEMPT_WINDOW}});
    }
  });
}
