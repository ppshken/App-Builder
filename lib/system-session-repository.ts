import {createHash,randomBytes} from 'node:crypto';
import type {UniversalDatabase,DatabaseSession} from './database-core';
import {SESSION_AGE,SESSION_IDLE,SESSION_TOUCH_INTERVAL} from './session-policy';
import {SystemAccountRepository} from './system-account-repository';

export type SessionAccount={id:number;name:string;email:string;role:string;username?:string;nickname?:string;department?:string;avatar?:string};
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const hash=(token:string)=>createHash('sha256').update(token).digest('hex');
const equality=(column:string,value:string|number)=>({column,operator:'eq' as const,value});
function timestamp(value:unknown) {
  if(typeof value!=='number'&&typeof value!=='string') throw new Error('Invalid session timestamp');
  const number=Number(value);if(!Number.isSafeInteger(number)||number<0) throw new Error('Invalid session timestamp');
  return number;
}
function checkTime(now:number){if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+SESSION_AGE))throw new Error('Invalid session time');}

/** All session mutations use the caller's system database; no fallback to the legacy DB. */
export class SystemSessionRepository {
  constructor(private readonly database:UniversalDatabase) {}
  async create(userId:number,now=Date.now()) {
    return this.database.transaction(session=>this.createInTransaction(session,userId,now));
  }
  async createInTransaction(session:DatabaseSession,userId:number,now=Date.now()) {
    checkTime(now);
    const token=randomBytes(32).toString('base64url');
    const user=await new SystemAccountRepository(session).findById(userId);
    if(!user||!user.active) throw new Error('Account unavailable');
    await session.execute({kind:'delete',table:'_sessions',filters:[{column:'expires_at',operator:'lte',value:now}]});
    await session.execute({kind:'delete',table:'_sessions',filters:[{column:'last_seen',operator:'lte',value:now-SESSION_IDLE}]});
    await session.execute({kind:'insert',table:'_sessions',values:{token_hash:hash(token),user_id:userId,created_at:now,last_seen:now,expires_at:now+SESSION_AGE}});
    return {token,expiresAt:now+SESSION_AGE};
  }
  async user(token:string,now=Date.now()):Promise<SessionAccount|null> {
    if(!tokenPattern.test(token)) return null;
    return this.database.transaction(session=>this.userInTransaction(session,token,now));
  }
  async userInTransaction(session:DatabaseSession,token:string,now=Date.now()):Promise<SessionAccount|null> {
    if(!tokenPattern.test(token)) return null;
    checkTime(now);
    const tokenHash=hash(token), filters=[equality('token_hash',tokenHash)];
    const row=(await session.execute({kind:'select',table:'_sessions',columns:['user_id','last_seen','expires_at'],filters,limit:1})).rows[0];
    if(!row) return null;
    const userId=Number(row.user_id);
    const user=await new SystemAccountRepository(session).findById(userId);
    const lastSeen=timestamp(row.last_seen),expiresAt=timestamp(row.expires_at);
    if(!user||!user.active||expiresAt<=now||lastSeen<=now-SESSION_IDLE) {
      await session.execute({kind:'delete',table:'_sessions',filters});return null;
    }
    if(now-lastSeen>=SESSION_TOUCH_INTERVAL||expiresAt<now+SESSION_AGE-SESSION_TOUCH_INTERVAL) {
      await session.execute({kind:'update',table:'_sessions',values:{last_seen:now,expires_at:now+SESSION_AGE},filters});
    }
    return this.account(session,user,userId);
  }
  async revoke(token:string) {
    if(!tokenPattern.test(token)) return;
    await this.database.execute({kind:'delete',table:'_sessions',filters:[equality('token_hash',hash(token))]});
  }
  async revokeAllForUser(userId:number) {
    if(!Number.isSafeInteger(userId)||userId<1)throw new Error('Invalid account id');
    await this.database.execute({kind:'delete',table:'_sessions',filters:[equality('user_id',userId)]});
  }
  private async account(session:DatabaseSession,row:Record<string,unknown>,id:number):Promise<SessionAccount> {
    const profile=(await session.execute({kind:'select',table:'_user_profiles',columns:['avatar'],filters:[equality('user_id',id)],limit:1})).rows[0];
    const result:SessionAccount={id,name:String(row.name),email:row.email==null?'':String(row.email),role:String(row.role)};
    for(const key of ['username','nickname','department'] as const) if(row[key])result[key]=String(row[key]);
    if(profile?.avatar)result.avatar=String(profile.avatar);
    return result;
  }
}
