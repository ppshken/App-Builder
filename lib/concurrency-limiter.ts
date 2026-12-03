export type LimiterOptions={
  name:string;
  maxConcurrency:number;
  maxQueue:number;
  waitTimeoutMs:number;
  busyMessage:string;
};

export type LimiterStats={
  name:string;
  active:number;
  queued:number;
  maxConcurrency:number;
  maxQueue:number;
};

type Waiter={
  resolve:()=>void;
  reject:(err:Error)=>void;
  timer?:ReturnType<typeof setTimeout>;
};

export class ConcurrencyLimiter{
  private active=0;
  private queue:Waiter[]=[];

  constructor(private readonly opts:LimiterOptions){}

  stats():LimiterStats{
    return {
      name:this.opts.name,
      active:this.active,
      queued:this.queue.length,
      maxConcurrency:this.opts.maxConcurrency,
      maxQueue:this.opts.maxQueue,
    };
  }

  private acquire():Promise<void>{
    if(this.active<this.opts.maxConcurrency){
      this.active++;
      return Promise.resolve();
    }
    if(this.queue.length>=this.opts.maxQueue){
      return Promise.reject(new Error(this.opts.busyMessage));
    }
    return new Promise<void>((resolve,reject)=>{
      const waiter:Waiter={resolve,reject};
      if(this.opts.waitTimeoutMs>0){
        waiter.timer=setTimeout(()=>{
          const idx=this.queue.indexOf(waiter);
          if(idx>=0)this.queue.splice(idx,1);
          reject(new Error(this.opts.busyMessage));
        },this.opts.waitTimeoutMs);
        if(typeof waiter.timer.unref==='function')waiter.timer.unref();
      }
      this.queue.push(waiter);
    });
  }

  private release(){
    const next=this.queue.shift();
    if(next){
      if(next.timer)clearTimeout(next.timer);
      next.resolve();
      return;
    }
    this.active=Math.max(0,this.active-1);
  }

  async run<T>(task:()=>Promise<T>):Promise<T>{
    await this.acquire();
    try{
      return await task();
    }finally{
      this.release();
    }
  }
}

function clampEnvInt(name:string,fallback:number,min:number,max:number):number{
  const n=Number(process.env[name]);
  if(!Number.isFinite(n)||n<=0)return fallback;
  return Math.max(min,Math.min(max,Math.floor(n)));
}

const g=globalThis as typeof globalThis&{
  __nocodePdfLimiter?:ConcurrencyLimiter;
  __nocodeAutomationLimiter?:ConcurrencyLimiter;
};

export function getPdfRenderLimiter():ConcurrencyLimiter{
  return g.__nocodePdfLimiter??=new ConcurrencyLimiter({
    name:'pdf-render',
    maxConcurrency:clampEnvInt('NOCODE_PDF_MAX_CONCURRENCY',2,1,6),
    maxQueue:clampEnvInt('NOCODE_PDF_MAX_QUEUE',16,2,64),
    waitTimeoutMs:clampEnvInt('NOCODE_PDF_QUEUE_TIMEOUT_MS',45_000,5_000,180_000),
    busyMessage:'คิวสร้าง PDF เต็มชั่วคราว กรุณารอสักครู่แล้วลองอีกครั้ง',
  });
}

export function getAutomationJobLimiter():ConcurrencyLimiter{
  return g.__nocodeAutomationLimiter??=new ConcurrencyLimiter({
    name:'automation-job',
    maxConcurrency:clampEnvInt('NOCODE_AUTOMATION_MAX_CONCURRENCY',4,1,16),
    maxQueue:clampEnvInt('NOCODE_AUTOMATION_MAX_QUEUE',64,4,256),
    waitTimeoutMs:clampEnvInt('NOCODE_AUTOMATION_QUEUE_TIMEOUT_MS',60_000,5_000,300_000),
    busyMessage:'คิวงาน Automation เต็มชั่วคราว ระบบจะลองใหม่อัตโนมัติ',
  });
}
