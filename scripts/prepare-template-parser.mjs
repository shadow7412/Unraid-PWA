// Local tests use the canonical compiled backend parser, not a second copy.
import {copyFileSync,symlinkSync,existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
const root=new URL("../",import.meta.url);
const file=p=>fileURLToPath(new URL(p,root));
copyFileSync(file("backend/dist/management/templatePatch.js"),file("terminal/templatePatch.js"));
for(const dep of ["saxes","xmlchars"]){
  const target=file("terminal/node_modules/"+dep);
  if(!existsSync(target))symlinkSync(file("backend/node_modules/"+dep),target,"dir");
}
