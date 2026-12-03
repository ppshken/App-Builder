import snapshot from './system-metadata-snapshot.json';
import type {DatabaseSchemaCommand} from './database-core';
import type {SystemMigration} from './database-migrations';
import {SYSTEM_IDENTITY_MIGRATIONS} from './system-identity-schema';
import {SYSTEM_USAGE_MIGRATION} from './system-usage-schema';
/** Reviewed static schema; capture script checks this against a fresh canonical legacy schema. */
export const SYSTEM_FOUNDATION_BASE_MIGRATIONS:readonly SystemMigration[]=[...SYSTEM_IDENTITY_MIGRATIONS,{id:'002_system_metadata',commands:snapshot.commands as DatabaseSchemaCommand[]}];
const sharedDatasets:SystemMigration={id:'004_shared_dataset_grants',commands:[
  {kind:'createTable',table:'_table_shares',primaryKey:['table_name','target_app_id'],columns:[
    {name:'table_name',type:'text'},
    {name:'target_app_id',type:'text'},
    ...(['read','create','update','delete','export'] as const).map(operation=>({
      name:'can_'+operation,type:'integer' as const,default:operation==='read'?1:0,allowedValues:[0,1],
    })),
  ],foreignKeys:[
    {columns:['table_name'],table:'_tables',referencedColumns:['name'],onDelete:'CASCADE'},
    {columns:['target_app_id'],table:'_applications',referencedColumns:['id'],onDelete:'CASCADE'},
  ]},
  {kind:'createIndex',table:'_table_shares',name:'_table_shares_target',columns:['target_app_id','table_name']},
]};
export const SYSTEM_FOUNDATION_ARCHIVE_MIGRATIONS:readonly SystemMigration[]=[...SYSTEM_FOUNDATION_BASE_MIGRATIONS,sharedDatasets];
const mediaStorage:SystemMigration={id:'005_system_media',commands:[
  {kind:'createTable',table:'_system_media',primaryKey:['kind','id'],columns:[
    {name:'kind',type:'text',allowedValues:['image','file']},
    {name:'id',type:'text'},
    ...(['name','mime','app_id','table_name','column_name','purpose','folder'] as const).map(name=>({name,type:'text' as const,default:''})),
    {name:'size',type:'integer'},
    {name:'user_id',type:'bigint',nullable:true},
    {name:'created_at',type:'bigint',nullable:true},
    {name:'data',type:'binary'},
  ]},
]};
const runtimeConfig:SystemMigration={id:'006_system_runtime_config',commands:[
  {kind:'createTable',table:'_legacy_config_imports',primaryKey:['app_id','kind'],columns:[
    {name:'app_id',type:'text'},{name:'kind',type:'text',allowedValues:['pdf-templates','list-card-templates']},
  ],foreignKeys:[{columns:['app_id'],table:'_applications',referencedColumns:['id'],onDelete:'CASCADE'}]},
  {kind:'createTable',table:'_system_push_subscriptions',primaryKey:['app_id','endpoint_hash'],columns:[
    {name:'app_id',type:'text'},{name:'endpoint_hash',type:'text'},{name:'user_id',type:'bigint'},
    {name:'session_hash',type:'text'},{name:'subscription_json',type:'text'},{name:'updated_at',type:'bigint'},
  ],foreignKeys:[
    {columns:['app_id'],table:'_applications',referencedColumns:['id'],onDelete:'CASCADE'},
    {columns:['session_hash'],table:'_sessions',referencedColumns:['token_hash'],onDelete:'CASCADE'},
    {columns:['user_id'],table:'_users',referencedColumns:['id'],onDelete:'CASCADE'},
  ]},
  {kind:'createIndex',table:'_system_push_subscriptions',name:'_system_push_subscriptions_user',columns:['app_id','user_id']},
  {kind:'createIndex',table:'_system_push_subscriptions',name:'_system_push_subscriptions_session',columns:['session_hash']},
]};
const pushDelivery:SystemMigration={id:'007_system_push_delivery',commands:[
  {kind:'createTable',table:'_system_push_deliveries',primaryKey:['app_id','job_id','step','endpoint_hash'],columns:[
    ...(['app_id','job_id','endpoint_hash'] as const).map(name=>({name,type:'text' as const})),
    {name:'step',type:'integer'},{name:'created_at',type:'bigint'},
    {name:'status',type:'text',allowedValues:['sending','sent','expired','failed','unknown']},
  ],foreignKeys:[{columns:['app_id'],table:'_applications',referencedColumns:['id'],onDelete:'CASCADE'}]},
  {kind:'createIndex',table:'_system_push_deliveries',name:'_system_push_deliveries_rate',columns:['app_id','created_at']},
]};
const serverConfig:SystemMigration={id:'008_system_server_config',commands:[
  {kind:'createTable',table:'_system_server_settings',primaryKey:['name'],columns:[
    {name:'name',type:'text'},{name:'value_json',type:'text'},
  ]},
  {kind:'createTable',table:'_system_external_postgres_profiles',primaryKey:['id'],columns:[
    ...(['id','label','host','database_name','user_name','schema_name','password_envelope'] as const).map(name=>({name,type:'text' as const})),
    {name:'port',type:'integer'},{name:'created_at',type:'bigint'},
  ]},
]};
const appBackupStages:SystemMigration={id:'009_system_app_backup_stages',commands:[
  {kind:'createTable',table:'_system_app_backup_stages',primaryKey:['id'],columns:[
    {name:'id',type:'text'},{name:'user_id',type:'bigint'},{name:'envelope',type:'text'},{name:'expires_at',type:'bigint'},
  ],foreignKeys:[{columns:['user_id'],table:'_users',referencedColumns:['id'],onDelete:'CASCADE'}]},
  {kind:'createIndex',table:'_system_app_backup_stages',name:'_system_app_backup_stages_expiry',columns:['expires_at']},
]};
const mediaExternalStorage:SystemMigration={id:'010_system_media_external_storage',commands:[
  {kind:'addColumn',table:'_system_media',column:{name:'storage_backend',type:'text',nullable:false,default:'db'}},
  {kind:'addColumn',table:'_system_media',column:{name:'storage_key',type:'text',nullable:false,default:''}},
]};
export const SYSTEM_FOUNDATION_MIGRATIONS:readonly SystemMigration[]=[...SYSTEM_FOUNDATION_BASE_MIGRATIONS,SYSTEM_USAGE_MIGRATION,sharedDatasets,mediaStorage,runtimeConfig,pushDelivery,serverConfig,appBackupStages,mediaExternalStorage];
