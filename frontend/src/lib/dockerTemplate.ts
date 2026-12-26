export type TemplateRow={type:"Port"|"Path"|"Variable"|"Label"|"Device";target:string;name:string;mode:string;value:string|null;masked:boolean;advanced:boolean;required:boolean;editable:boolean};
export type TemplateData={action:"edit"|"adopt";view:{revision:string;name:string;repository:string;network:string;rows:TemplateRow[];preservedExtraParameters:boolean};revision:string;templateRevision:string|null;warnings:string[];targetSuggestions?:string[]};
export type TemplateChange={kind:"repository";value:string}|{kind:"set";type:string;target:string;value:string;mode?:string}|{kind:"remove";type:string;target:string;mode?:string}|{kind:"add";type:"Port"|"Path";target:string;value:string;name:string;mode:string};
export type EditorResult<T>={ok:true;result:T}|{ok:false;error:string;conflicts?:Record<string,string[]>};
export async function templateRequest<T>(server:string,id:string,input:Record<string,unknown>,signal?:AbortSignal):Promise<EditorResult<T>>{
  try{
    const response=await fetch("/terminal-api/docker-template?server="+encodeURIComponent(server),{
      method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal,
      headers:{"content-type":"application/json","x-terminal-template":"1"},body:JSON.stringify({...input,id}),
    });
    if(response.status===403||response.status===404)return {ok:false,error:"Editor unavailable"};
    const data=await response.json();
    if(data?.ok===true)return data;
    return {ok:false,error:typeof data?.error==="string"?data.error:"Editor unavailable",conflicts:data?.conflicts};
  }catch{return {ok:false,error:"Editor unavailable"};}
}
