import {withApplication} from './application-context';
import {applicationScopeFor} from './applications';
import {ownerExists,sessionUser} from './auth';
import {accessFor} from './permissions';
import {resolveRequestIdentity,type RequestIdentityOptions} from './request-identity';

export function legacyRequestIdentity(token:string,options?:RequestIdentityOptions){
  return resolveRequestIdentity({
    user:token=>sessionUser(token),
    needsSetup:()=>!ownerExists(),
    application:(user,id)=>applicationScopeFor(user,id),
    access:(user,application)=>application?withApplication(application,()=>accessFor(user)):accessFor(user),
  },token,options);
}
