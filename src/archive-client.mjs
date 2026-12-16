/** Local worker bridge. Selected files never leave the user's browser. */
export function createArchiveClient({workerFactory,notes=false}={}) {
  let worker=null,sequence=0;
  const pending=new Map();
  const stop=message=>{
    for(const job of pending.values()){job.cleanup();job.reject(new Error(message));}
    pending.clear();worker?.terminate();worker=null;
  };
  const connect=()=>{
    if(worker)return worker;
    if(workerFactory)worker=workerFactory();
    else {
      if(typeof globalThis.Worker!=='function')throw new Error('Este navegador no permite procesar bases grandes en segundo plano. Abre el enlace en una versión actual de Chrome o Edge.');
      const embedded=globalThis.__GRANJITA_ARCHIVE_WORKER_SOURCE__;
      if(embedded){const url=URL.createObjectURL(new Blob([embedded],{type:'text/javascript'}));worker=new Worker(url);URL.revokeObjectURL(url);}
      else worker=new Worker(new URL('./src/archive-worker.mjs?v=comparaciones-productos',globalThis.document.baseURI),{type:'module'});
    }
    worker.onmessage=event=>{
      const message=event.data||{},job=pending.get(message.id);
      if(!job)return;
      if(message.type==='progress'){job.onProgress?.(message.progress);return;}
      pending.delete(message.id);job.cleanup();
      if(message.type==='error'){const error=new Error(message.error?.message||'No se pudo completar la operación del histórico.');error.name=message.error?.name||'Error';job.reject(error);}
      else job.resolve(message.result);
    };
    worker.onerror=()=>stop('Se interrumpió el procesamiento. El histórico anterior sigue guardado; recarga e intenta de nuevo.');
    worker.onmessageerror=()=>stop('No se pudo recuperar el resultado del procesamiento. El histórico anterior se conservó.');
    if(notes)worker.postMessage({command:'initialize-notes'});
    return worker;
  };
  return {
    request(command,payload={}, {signal,onProgress}={}){
      return new Promise((resolve,reject)=>{
        if(signal?.aborted){const error=new Error('La operación se canceló.');error.name='AbortError';reject(error);return;}
        let instance;try{instance=connect();}catch(error){reject(error);return;}
        const id='archive-'+(++sequence);
        const cancel=()=>instance.postMessage({id:'cancel-'+id,command:'cancel',payload:{targetId:id}});
        const cleanup=()=>signal?.removeEventListener('abort',cancel);
        pending.set(id,{resolve,reject,cleanup,onProgress});
        signal?.addEventListener('abort',cancel,{once:true});
        try{instance.postMessage({id,command,payload});}catch(error){pending.delete(id);cleanup();reject(error);}
      });
    },
    close(){stop('La operación se interrumpió al cerrar el procesador local.');},
  };
}
