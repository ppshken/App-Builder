import {AuthError} from './auth-error';
import {ownerSetupFields,profileFields} from './account-fields';
import {validPassword} from './account-password-validation';
import {tokenHash} from './auth-attempt-policy';
import {hashPassword,verifyPassword} from './password';
import type {DatabaseFilter,DatabaseSession,UniversalDatabase} from './database-core';
import {countSystemAuthAttempt,createSystemLogin} from './system-login';
import {SystemSessionRepository} from './system-session-repository';

const eq=(column:string,value:string|number):DatabaseFilter=>({column,operator:'eq',value});
const setupConflict=()=>new AuthError('สร้างบัญชีเจ้าของแอปแล้ว กรุณาเข้าสู่ระบบ',409);
const accountChanged=()=>new AuthError('บัญชีมีการเปลี่ยนแปลง กรุณาลองใหม่',409);

export class SystemAccountService {
  private readonly sessions:SystemSessionRepository;
  constructor(private readonly database:UniversalDatabase){
    this.sessions=new SystemSessionRepository(database);
  }

  async needsSetup(session:DatabaseSession=this.database) {
    return (await session.execute({kind:'select',table:'_users',columns:['id'],limit:1})).rows.length===0;
  }

  async setupOwner(input:Record<string,unknown>){
    if(!await this.needsSetup())throw setupConflict();
    const {password,...fields}=ownerSetupFields(input);
    await countSystemAuthAttempt(this.database,fields.username);
    const passwordHash=await hashPassword(password);
    return this.database.transaction(async session=>{
      await session.execute({kind:'authAttemptLock'});
      if(!await this.needsSetup(session))throw setupConflict();
      const {rows}=await session.execute({
        kind:'insert',table:'_users',values:{...fields,role:'owner',password_hash:passwordHash,created_at:Date.now()},returning:['id'],
      });
      const id=Number(rows[0]?.id);
      const {token,expiresAt}=await this.sessions.createInTransaction(session,id);
      await session.execute({kind:'delete',table:'_auth_attempts',filters:[{column:'scope',operator:'ne',value:''}]});
      return {token,expiresAt,user:{...fields,id,role:'owner',email:fields.email??''}};
    });
  }

  async profile(token:string){
    const user=await this.requireUser(token);
    const {rows}=await this.database.execute({kind:'select',table:'_roles',columns:['label'],filters:[eq('name',user.role)],limit:1});
    return {user,roleLabel:String(rows[0]?.label||user.role),active:true};
  }

  async updateProfile(token:string,input:Record<string,unknown>){
    const user=await this.requireUser(token);
    if(input.op==='password'){
      await this.changePassword(token,user,input);
      return {ok:true};
    }
    const {avatar,...fields}=profileFields(input);
    await this.database.transaction(async session=>{
      const updated=await session.execute({kind:'update',table:'_users',values:fields,filters:[eq('id',user.id),eq('active',1)]});
      if(updated.affected!==1)throw accountChanged();
      const filters=[eq('user_id',user.id)];
      const result=await session.execute({kind:'update',table:'_user_profiles',values:{avatar},filters});
      if(!result.affected)await session.execute({kind:'insert',table:'_user_profiles',values:{user_id:user.id,avatar}});
    });
    return this.profile(token);
  }

  private async requireUser(token:string){
    const user=await this.sessions.user(token);
    if(!user)throw new AuthError('กรุณาเข้าสู่ระบบ',401);
    return user;
  }

  private async changePassword(token:string,user:{id:number;username?:string;email:string},input:Record<string,unknown>){
    const password=validPassword(input.password),current=input.currentPassword;
    if(typeof current!=='string'||current.length>128)throw new AuthError('กรุณากรอกรหัสผ่านเดิม');
    const checked=await createSystemLogin(this.database)({username:user.username||user.email,password:current});
    await this.sessions.revoke(checked.token);
    if(checked.user.id!==user.id)throw accountChanged();
    const filters=[eq('id',user.id),eq('active',1)];
    const {rows}=await this.database.execute({kind:'select',table:'_users',columns:['password_hash'],filters,limit:1});
    const previous=rows[0]?.password_hash;
    if(typeof previous!=='string'||!await verifyPassword(current,previous))throw new AuthError('รหัสผ่านเดิมไม่ถูกต้อง');
    const passwordHash=await hashPassword(password);
    await this.database.transaction(async session=>{
      const updated=await session.execute({kind:'update',table:'_users',values:{password_hash:passwordHash},filters:[...filters,eq('password_hash',previous)]});
      if(updated.affected!==1)throw accountChanged();
      await session.execute({kind:'delete',table:'_sessions',filters:[eq('user_id',user.id),{column:'token_hash',operator:'ne',value:tokenHash(token)}]});
    });
  }
}
