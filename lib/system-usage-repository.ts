import type {DatabaseSession} from './database-core';

type LoginEvent='login'|'login_failed';
type LoginActor={id:number;name:string};

/** Writes server-generated metadata only. Login request fields never enter the history. */
export class SystemUsageRepository {
  constructor(private readonly database:DatabaseSession) {}

  async recordLogin(actor:LoginActor,event:LoginEvent) {
    await this.recordAuth(actor,event,'login',event==='login'?200:401);
  }

  async recordLogout(actor:LoginActor) {
    await this.recordAuth(actor,'logout','logout',200);
  }

  private async recordAuth(actor:LoginActor,event:LoginEvent|'logout',target:'login'|'logout',status:number) {
    await this.database.execute({
      kind:'insert',
      table:'_app_usage',
      values:{
        app_id:null,
        actor_id:actor.id,
        actor_name:actor.name,
        event,
        target,
        status,
        occurred_at:Date.now(),
      },
    });
  }
}
