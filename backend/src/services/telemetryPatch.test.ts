import assert from "node:assert/strict";
import {it} from "node:test";
import {telemetryPatch} from "./telemetryPatch.js";
it("sends only changed fields, retains explicit null, excludes unchanged static artwork and marks deletions",()=>{
  const image="fixture-static-case-artwork".repeat(1000);
  assert.deepEqual(telemetryPatch({overview:{cpuPercent:10,caseImage:image,unknown:1,ports:[1]}},{overview:{cpuPercent:null,caseImage:image,ports:[1],memoryPercent:30}}),[
    {path:["overview","unknown"],remove:true},{path:["overview","cpuPercent"],value:null},{path:["overview","memoryPercent"],value:30}
  ]);
});
