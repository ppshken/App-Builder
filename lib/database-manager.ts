import type {UniversalDatabase} from './database-core';

export type DatabaseScope = {kind:'system'} | {kind:'managed'|'external'; appId:string; sourceId:string};
export type DatabaseFactory = () => Promise<UniversalDatabase>;
function scopeKey(scope:DatabaseScope) {
  if(scope.kind==='system') return JSON.stringify(['system']);
  if(!scope.appId||!scope.sourceId) throw new Error('Database scope is incomplete');
  return JSON.stringify([scope.kind,scope.appId,scope.sourceId]);
}
/** Server-owned registry. Scope is resolved by authorization, never by an untrusted request body. */
export class DatabaseConnectionManager {
  private readonly factories=new Map<string,DatabaseFactory>();
  private readonly connections=new Map<string,Promise<UniversalDatabase>>();
  private closing:Promise<void>|undefined;
  register(scope:DatabaseScope,factory:DatabaseFactory) {
    if(this.closing) throw new Error('Database manager closed');
    const key=scopeKey(scope);
    if(this.factories.has(key)) throw new Error('Database scope already registered');
    this.factories.set(key,factory);
  }
  async resolve(scope:DatabaseScope):Promise<UniversalDatabase> {
    if(this.closing) throw new Error('Database manager closed');
    const key=scopeKey(scope), factory=this.factories.get(key);
    if(!factory) throw new Error('Database scope unavailable');
    let connection=this.connections.get(key);
    if(!connection) {
      connection=Promise.resolve().then(factory);
      this.connections.set(key,connection);
      connection.catch(()=>{if(this.connections.get(key)===connection)this.connections.delete(key);});
    }
    return connection;
  }
  close():Promise<void> {
    return this.closing??=this.dispose();
  }
  private async dispose() {
    // An opening connection still belongs to this manager and must also be closed.
    const results=await Promise.allSettled([...this.connections.values()].map(async connection=>(await connection).close()));
    this.connections.clear(); this.factories.clear();
    if(results.some(result=>result.status==='rejected')) throw new Error('One or more database connections could not close');
  }
}
