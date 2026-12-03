import type {DatabaseSession} from './database-core';

/** Internal account reads; password hashes are deliberately excluded from this projection. */
const accountColumns=['id','name','email','role','active','created_at','username','nickname','department'];
export class SystemAccountRepository {
  constructor(private readonly database: DatabaseSession) {}
  async findById(id:number) {
    if(!Number.isSafeInteger(id)||id<1) throw new Error('Invalid account id');
    const result=await this.database.execute({kind:'select',table:'_users',columns:accountColumns,filters:[{column:'id',operator:'eq',value:id}],limit:1});
    return result.rows[0]??null;
  }
  async page(afterId=0,limit=50) {
    if(!Number.isSafeInteger(afterId)||afterId<0) throw new Error('Invalid account cursor');
    return (await this.database.execute({kind:'select',table:'_users',columns:accountColumns,filters:[{column:'id',operator:'gt',value:afterId}],order:[{column:'id'}],limit})).rows;
  }
}
