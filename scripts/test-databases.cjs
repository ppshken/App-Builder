const {spawnSync}=require('node:child_process');
const path=require('node:path');
process.chdir(path.join(__dirname,'..'));
function run(args){const result=spawnSync(process.execPath,args,{stdio:'inherit'});if(result.status!==0)process.exit(result.status??1);}
run(['node_modules/typescript/bin/tsc','--target','ES2022','--module','commonjs','--resolveJsonModule','--moduleResolution','node','--esModuleInterop','--skipLibCheck','--strict','--outDir','.test-build','lib/auth.ts','lib/system-login.ts','lib/system-auth-http.ts','lib/system-applications-http.ts','lib/system-table-http.ts','lib/system-action-http.ts','lib/system-automation-engine.ts','lib/system-runtime.ts','lib/system-table-preview.ts','lib/system-deletion-recovery-store.ts','lib/application-membership.ts','lib/managed-data-migration.ts','lib/managed-schema.ts','lib/system-foundation-backup.ts','lib/system-release-revisions.ts','lib/system-foundation-runtime.ts','lib/system-application-metadata.ts','lib/system-foundation-startup.ts','lib/system-identity-startup.ts','lib/database-migrations.ts','lib/database-core.ts','lib/database-sqlite.ts','lib/database-config.ts','lib/database-manager.ts','lib/system-account-repository.ts','lib/system-session-repository.ts','lib/system-membership-repository.ts','lib/system-role-repository.ts','lib/system-authorization.ts','lib/postgres-adapter.ts','lib/postgres-secrets.ts']);
if(process.argv.includes('--preview-table'))run(['scripts/test-postgres.cjs','--preview-table']);
else {
run(['node_modules/typescript/bin/tsc','--target','ES2022','--lib','ES2023,DOM','--module','commonjs','--moduleResolution','node','--esModuleInterop','--skipLibCheck','--strict','--resolveJsonModule','--outDir','.test-build','lib/async-expression.ts','lib/system-expression-reader.ts']);
run(['--test','tests/async-expression.test.cjs']);
run(['scripts/capture-system-metadata.cjs']);
run(['--test','tests/auth-login-core.test.cjs','tests/system-authorization.test.cjs','tests/database-core.test.cjs','tests/postgres-query.test.cjs']);
if(process.argv.includes('--postgres')) run(['scripts/test-postgres.cjs',...(process.argv.includes('--browser')?['--browser']:[])]);
}
