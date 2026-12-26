// Local cache completions wake only interested subscribers. A listener cannot
// interrupt completion or turn a failed read into a transport failure.
const listeners=new Set<(profileId:string)=>void>();
export function onTelemetryChange(listener:(profileId:string)=>void){listeners.add(listener);return()=>listeners.delete(listener);}
export function notifyTelemetryChange(profileId:string){for(const listener of listeners){try{listener(profileId);}catch{/* subscriber isolated */}}}
