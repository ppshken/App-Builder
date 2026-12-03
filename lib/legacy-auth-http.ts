import {createAuthHttpHandlers} from './auth-http';
import {AuthError,login,revokeSession,sessionUser} from './auth';
import {recordAppUsage} from './app-usage';
import {readBody} from './api';
import {legacyRequestIdentity} from './legacy-request-identity';
import {db} from './db';

export const legacyAuthHttp=createAuthHttpHandlers({
  login,
  async session(token){
    const {user,needsSetup,access}=await legacyRequestIdentity(token,{includeSetup:true});
    return {user,needsSetup,access};
  },
  logout(token,allDevices){
    const user=sessionUser(token);
    if(user)recordAppUsage(db,user,null,'logout','logout');
    if(allDevices){
      if(!user)throw new AuthError('กรุณาเข้าสู่ระบบ',401);
      db.prepare('DELETE FROM _sessions WHERE user_id=?').run(user.id);
    }else revokeSession(token);
  },
},readBody);
