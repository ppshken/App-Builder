import type {DatabaseSession,UniversalDatabase} from './database-core';
import {SystemAccountService} from './system-account-service';
import {SystemAuthorization} from './system-authorization';
import {SystemSessionRepository} from './system-session-repository';
import {systemApplicationScope} from './system-application-scope';
import {resolveRequestIdentity,type RequestIdentityOptions} from './request-identity';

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

  resolve(token:string,options?:RequestIdentityOptions){
    return this.database.transaction(session=>this.resolveInSession(session,token,options));
  }

  resolveInSession(session:DatabaseSession,token:string,options?:RequestIdentityOptions){
    return resolveRequestIdentity({
      user:token=>this.sessions.userInTransaction(session,token),
      needsSetup:()=>this.accounts.needsSetup(session),
      application:(user,id)=>systemApplicationScope(session,user,id),
      access:(user,application)=>this.authorization.accessInSession(session,user,application),
    },token,options);
  }
}
