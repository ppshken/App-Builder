export async function register(){
  if(process.env.NEXT_RUNTIME==='nodejs'&&process.env.NEXT_PHASE!=='phase-production-build'){
    const {isUniversalPostgresRuntime,getSystemRuntime}=await import('./lib/system-runtime');
    if(isUniversalPostgresRuntime()){
      const {startSystemAutomationWorker}=await import('./lib/system-automation-engine');
      startSystemAutomationWorker(async()=>(await getSystemRuntime()).database);
      const {startScheduledReportWorker}=await import('./lib/scheduled-reports');
      startScheduledReportWorker();
      const directory=process.env.SYSTEM_BACKUP_DIR?.trim();
      if(directory&&process.env.SYSTEM_BACKUP_KEY?.trim()){
        const {resolve}=await import('node:path');
        const {startSystemBackupRetentionWorker}=await import('./lib/system-backup-retention');
        startSystemBackupRetentionWorker(async()=>(await getSystemRuntime()).database,resolve(directory));
      }
      return;
    }
    const {startWorkflowWorker}=await import('./lib/workflow-runner');startWorkflowWorker();
    const {startRehearsalSupervisor}=await import('./lib/rehearsal-supervisor');startRehearsalSupervisor();
    const {startBackupRetentionWorker}=await import('./lib/backup-retention-worker');startBackupRetentionWorker();
    const {startRawDataCleanup}=await import('./lib/raw-data-jobs');startRawDataCleanup();
  }
}
