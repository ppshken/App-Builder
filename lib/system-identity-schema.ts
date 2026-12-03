import type {SystemMigration} from './database-migrations';
/** New-system identity schema only. Never use this bundle to adopt an existing legacy DB. */
export const SYSTEM_IDENTITY_MIGRATIONS:readonly SystemMigration[]=[{id:'001_system_identity',commands:[
  {kind:'createTable',table:'_roles',columns:[{name:'name',type:'text'},{name:'label',type:'text'},{name:'builder',type:'integer',default:0,allowedValues:[0,1]}],primaryKey:['name'],unique:[['label']]},
  {kind:'createTable',table:'_users',columns:[{name:'id',type:'integer',identity:true},{name:'name',type:'text'},{name:'email',type:'text',nullable:true},{name:'password_hash',type:'text'},{name:'role',type:'text',default:'owner'},{name:'active',type:'integer',default:1,allowedValues:[0,1]},{name:'created_at',type:'bigint'},{name:'username',type:'text',default:''},{name:'nickname',type:'text',default:''},{name:'department',type:'text',default:''}],primaryKey:['id'],unique:[['email']],foreignKeys:[{columns:['role'],table:'_roles',referencedColumns:['name'],onDelete:'RESTRICT'}]},
  {kind:'createTable',table:'_sessions',columns:[{name:'token_hash',type:'text'},{name:'user_id',type:'bigint'},{name:'created_at',type:'bigint'},{name:'last_seen',type:'bigint'},{name:'expires_at',type:'bigint'}],primaryKey:['token_hash'],foreignKeys:[{columns:['user_id'],table:'_users',referencedColumns:['id'],onDelete:'CASCADE'}]},
  {kind:'createTable',table:'_user_profiles',columns:[{name:'user_id',type:'bigint'},{name:'avatar',type:'text',default:''}],primaryKey:['user_id'],foreignKeys:[{columns:['user_id'],table:'_users',referencedColumns:['id'],onDelete:'CASCADE'}]},
  {kind:'createTable',table:'_auth_attempts',columns:[{name:'scope',type:'text'},{name:'count',type:'integer'},{name:'expires_at',type:'bigint'}],primaryKey:['scope']},
  {kind:'createIndex',name:'_users_username',table:'_users',columns:['username'],unique:true,asciiCaseInsensitive:true,nonEmptyColumn:'username'},
  {kind:'createIndex',name:'_users_email',table:'_users',columns:['email'],unique:true,asciiCaseInsensitive:true,nonEmptyColumn:'email'},
  {kind:'createIndex',name:'_sessions_user',table:'_sessions',columns:['user_id']},
]}];
