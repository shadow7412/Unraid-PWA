export type TelemetryPatch={path:string[];value:unknown}|{path:string[];remove:true};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);

/** Arrays are atomic samples; unchanged static nested data (especially the
 * case image) is not resent with every CPU/memory sample. Explicit null and
 * deletion remain distinct, so no missing field turns into fabricated data. */
export function telemetryPatch(previous:unknown,next:unknown,path:string[]=[]):TelemetryPatch[]{
  if(Object.is(previous,next))return [];
  if(object(previous)&&object(next)){
    return [
      ...Object.keys(previous).filter(key=>previous[key]!==undefined&&(!Object.hasOwn(next,key)||next[key]===undefined)).map(key=>({path:[...path,key],remove:true as const})),
      ...Object.keys(next).filter(key=>next[key]!==undefined).flatMap(key=>Object.hasOwn(previous,key)?telemetryPatch(previous[key],next[key],[...path,key]):[{path:[...path,key],value:next[key]}]),
    ];
  }
  if(Array.isArray(previous)&&Array.isArray(next)&&JSON.stringify(previous)===JSON.stringify(next))return [];
  return [{path,value:next}];
}
