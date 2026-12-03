import {evaluateAsyncExpression} from './async-expression';
import type {DatabaseSession} from './database-core';
import {asBoolean} from './expression';
import {systemExpressionReader} from './system-expression-reader';
import type {ManagedRuntimeContext} from './system-managed-runtime';
import {systemExpressionUser} from './system-user-settings';
import {formatViewDisplayName} from './view-display-name';
import type {AppView} from './views';

export function systemViewExpressions(session:DatabaseSession,context:ManagedRuntimeContext,previewEmail:string){
  const reader=systemExpressionReader(session,context),now=new Date();
  let actor:ReturnType<typeof systemExpressionUser>|undefined;
  async function evaluate(source:string){
    return evaluateAsyncExpression(source,{},reader,{
      ...await (actor??=systemExpressionUser(session,context.application.id,context.user,context.access)),
      now,userEmail:previewEmail,
    });
  }
  return {
    async visible(source:unknown){return typeof source!=='string'||!source.trim()||asBoolean(await evaluate(source));},
    async rename<T extends Pick<AppView,'label'|'display'>>(view:T,onError?:(message:string)=>void):Promise<T>{
      const display=view.display;
      let label=typeof display?.display_name==='string'&&display.display_name.trim()||view.label;
      if(display?.display_name_mode==='formula'&&typeof display.display_name_expr==='string'&&display.display_name_expr.trim()){
        try{label=formatViewDisplayName(await evaluate(display.display_name_expr))||label;}
        catch(error){onError?.((error as Error).message);}
      }
      return {...view,label};
    },
  };
}
