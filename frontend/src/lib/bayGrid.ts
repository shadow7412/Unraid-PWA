import type {PhysicalBayLayout} from "../types";

// The existing Express JSON body limit is 256 KiB. Even an empty bay needs
// these fields in the persisted format, so a larger grid could never be saved.
const bodyBytes=256*1024;
const minimumBayBytes=JSON.stringify({id:"00000000-0000-4000-8000-000000000000",label:"Bay 1",serial:""}).length;
export function gridDimensions(rows:string,columns:string):{rows:number;columns:number}|{error:string}{
  const r=Number(rows),c=Number(columns),n=r*c;
  if(!Number.isSafeInteger(r)||!Number.isSafeInteger(c)||r<1||c<1)
    return {error:"Enter positive whole numbers for rows and columns."} as const;
  if(!Number.isSafeInteger(n)||n>Math.floor(bodyBytes/minimumBayBytes))
    return {error:"This grid would exceed the server's 256 KiB layout request limit."} as const;
  return {rows:r,columns:c} as const;
}
export const gridRows=(layout:PhysicalBayLayout)=>Math.ceil(layout.bays.length/layout.columns);
export function makeBayGrid(old:PhysicalBayLayout,rows:number,columns:number):{layout:PhysicalBayLayout;removed:number}{
  const kept=new Set<string>();
  const bays=Array.from({length:rows*columns},(_,index)=>{
    const row=Math.floor(index/columns),col=index%columns;
    const prior=col<old.columns?old.bays[row*old.columns+col]:undefined;
    if(prior)kept.add(prior.id);
    return {id:prior?.id??crypto.randomUUID(),label:"Bay "+(index+1),serial:prior?.serial??""};
  });
  return {layout:{columns,bays},removed:old.bays.filter(b=>b.serial&&!kept.has(b.id)).length};
}
export function fitsBayRequest(body:string):boolean {
  return new TextEncoder().encode(body).length<=bodyBytes;
}
