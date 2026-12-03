import type {SystemMigration} from './database-migrations';

export const SYSTEM_USAGE_MIGRATION:SystemMigration={
  id:'003_system_usage',
  commands:[
    {kind:'createTable',table:'_app_usage',primaryKey:['id'],columns:[
      {name:'id',type:'integer',identity:true},
      {name:'app_id',type:'text',nullable:true},
      {name:'actor_id',type:'bigint'},
      {name:'actor_name',type:'text'},
      {name:'event',type:'text'},
      {name:'target',type:'text'},
      {name:'status',type:'integer'},
      {name:'occurred_at',type:'bigint'},
      {name:'error_detail',type:'text',default:''},
      {name:'request_json',type:'text',default:''},
      {name:'duration_ms',type:'real',nullable:true},
    ]},
    {kind:'createIndex',table:'_app_usage',name:'_app_usage_app_time',columns:['app_id','occurred_at']},
    {kind:'createIndex',table:'_app_usage',name:'_app_usage_actor_time',columns:['actor_id','occurred_at']},
    {kind:'createIndex',table:'_app_usage',name:'_app_usage_time_id',columns:['occurred_at','id']},
  ],
};
