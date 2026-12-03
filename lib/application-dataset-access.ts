import type {TableAccess} from './access';

export const DATASET_OPERATIONS=['read','create','update','delete','export'] as const;
export const DATASET_GRANT_COLUMNS=['can_read','can_create','can_update','can_delete','can_export'] as const;

export function ownedDatasetAccess(sourceKind:unknown):TableAccess{
  const writable=sourceKind!=='EXTERNAL_REST_API';
  return {read:true,create:writable,update:writable,delete:writable,export:true};
}

export function datasetGrantAccess(grant?:Record<string,unknown>):TableAccess{
  const read=!!grant?.can_read;
  return {
    read,
    create:read&&!!grant?.can_create,
    update:read&&!!grant?.can_update,
    delete:read&&!!grant?.can_delete,
    export:read&&!!grant?.can_export,
  };
}

export function limitSharedDatasetAccess(rights:TableAccess,grant?:Record<string,unknown>){
  const ceiling=datasetGrantAccess(grant);
  for(const operation of DATASET_OPERATIONS)rights[operation]=!!rights[operation]&&!!ceiling[operation];
}
