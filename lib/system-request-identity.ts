import type {DatabaseSession,UniversalDatabase} from './database-core';
import {SystemAccountService} from './system-account-service';
import {SystemAuthorization} from './system-authorization';
import {SystemSessionRepository} from './system-session-repository';
import {systemApplicationScope} from './system-application-scope';
import {resolveRequestIdentity,type RequestIdentityOptions} from './request-identity';
import {hashCacheToken,serverCache} from './server-cache';

function identityCacheKey(token:string,options?:RequestIdentityOptions){
  return `${hashCacheToken(token)}:${options?.appId??''}:${options?.expectedAppId??''}:${options?.allowUnavailableApp?1:0}:${options?.platformAccess?1:0}:${options?.includeSetup?1:0}`;
}

/** Resolves the session, application and permissions against one configured system database. */
export class SystemRequestIdentity {
  private readonly sessions:SystemSessionRepository;
  private readonly accounts:SystemAccountService;
  private readonly authorization:SystemAuthorization;

  constructor(private readonly database:UniversalDatabase) {
    this.sessions=new SystemSessionRepository(database);
    this.accounts=new SystemAccountService(database);
    this.authorization=new SystemAuthorization(database);
  }

  async resolve(token:string,options?:RequestIdentityOptions){
    if(token){
      const key=identityCacheKey(token,options);
      const cached=serverCache.identity.get(key) as Awaited<ReturnType<typeof resolveRequestIdentity>>|undefined;
      if(cached)return cached;
      const fresh=await this.database.transaction(session=>this.resolveInSession(session,token,options));
      if(fresh.user)serverCache.identity.set(key,fresh,15_000);
      return fresh;
    }
    return this.database.transaction(session=>this.resolveInSession(session,token,options));
  }

  async resolveInSession(session:DatabaseSession,token:string,options?:RequestIdentityOptions){
    if(token){
      const key=identityCacheKey(token,options);
      const cached=serverCache.identity.get(key) as Awaited<ReturnType<typeof resolveRequestIdentity>>|undefined;
      if(cached)return cached;
      const fresh=await resolveRequestIdentity({
        user:t=>this.sessions.userInTransaction(session,t),
        needsSetup:()=>this.accounts.needsSetup(session),
        application:(user,id)=>systemApplicationScope(session,user,id),
        access:(user,application)=>this.authorization.accessInSession(session,user,application),
      },token,options);
      if(fresh.user)serverCache.identity.set(key,fresh,15_000);
      return fresh;
    }
    return resolveRequestIdentity({
      user:t=>this.sessions.userInTransaction(session,t),
      needsSetup:()=>this.accounts.needsSetup(session),
      application:(user,id)=>systemApplicationScope(session,user,id),
      access:(user,application)=>this.authorization.accessInSession(session,user,application),
    },token,options);
  }
}
