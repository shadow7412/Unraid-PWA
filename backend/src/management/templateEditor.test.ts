import { test } from "node:test";
import assert from "node:assert/strict";
import { planTemplatePatch, readTemplateView, templateEditorEligibility, makeAdoptionDraft } from "./templatePatch.js";
// Deliberately synthetic, never loaded from a user's server.
const syntheticEditorXml = `<?xml version="1.0"?>
<Container version="2">
  <Name>Example Media</Name>
  <Repository>ghcr.io/example/media:1.4</Repository>
  <Network>bridge</Network>
  <ExtraParams>--memory=512m --security-opt=no-new-privileges</ExtraParams>
  <Icon>https://example.invalid/icon.png</Icon>
  <Config Name="Web port" Target="8080" Default="8080" Mode="tcp" Type="Port" Display="always" Required="true" Mask="false">8090</Config>
  <Config Name="App data" Target="/config" Mode="rw" Type="Path" Display="always" Required="true">/mnt/user/appdata/example-media</Config>
  <Config Name="Library" Target="/media" Mode="ro" Type="Path" Display="always">/mnt/user/media</Config>
  <Config Name="Timezone" Target="TZ" Type="Variable" Display="always">Australia/Melbourne</Config>
  <Config Name="Access token" Target="API_TOKEN" Default="synthetic-private-default" Type="Variable" Mask="true" Display="advanced">synthetic-private-token</Config>
  <Config Name="Service description" Target="org.opencontainers.image.description" Type="Label" Display="advanced">Example media service</Config>
  <Config Name="Video device" Target="/dev/dri" Mode="" Type="Device" Display="advanced">/dev/dri</Config>
  <!-- arbitrary vendor-specific data survives a patch -->
  <VendorSpecific xml:lang="en"><Option foo="bar">do not touch &amp; keep</Option></VendorSpecific>
</Container>`;


test("redacted template projection exposes typed entries, never raw XML, secret defaults or environment values", () => {
  const view=readTemplateView(syntheticEditorXml);
  assert.equal(view.name,"Example Media");
  assert.equal(view.rows.find(r=>r.target==="8080")?.value,"8090");
  assert.equal(view.rows.find(r=>r.target==="API_TOKEN")?.value,null);
  assert.equal(view.rows.find(r=>r.target==="TZ")?.value,null);
  assert.equal(view.rows.find(r=>r.type==="Device")?.editable,false);
  assert.equal(view.preservedExtraParameters,true);
  const json=JSON.stringify(view);
  for(const hidden of ["synthetic-private-token","synthetic-private-default","Australia/Melbourne","--security-opt","VendorSpecific"]) assert.ok(!json.includes(hidden));
});

test("typed port patch leaves every unrelated XML byte and secret unchanged; preview redacts secret replacement", () => {
  const view=readTemplateView(syntheticEditorXml);
  const result=planTemplatePatch(syntheticEditorXml,[{kind:"set",type:"Port",target:"8080",value:"8091"}],view.revision);
  assert.equal(result.xml,syntheticEditorXml.replace(">8090<",">8091<"));
  const secret=planTemplatePatch(result.xml,[{kind:"set",type:"Variable",target:"API_TOKEN",value:"replacement-private"}],result.stagedRevision);
  assert.ok(!JSON.stringify(secret.diff).includes("replacement-private"));
  assert.equal(secret.xml,result.xml.replace(">synthetic-private-token<",">replacement-private<"));
  assert.throws(()=>planTemplatePatch(secret.xml,[{kind:"set",type:"Port",target:"8080",value:"8092"}],view.revision),/revision changed/);
  assert.throws(()=>readTemplateView('<!DOCTYPE Container [<!ENTITY x SYSTEM "file:///etc/passwd">]><Container/>'),/DOCTYPE/);
});

test("adoption requires verified template/runtime identity, rejects Compose and unknown manager labels",()=>{
  const template=readTemplateView(syntheticEditorXml);
  const base={name:template.name!,repository:template.repository!,labels:{},template,verifiedRuntimeMatch:true};
  assert.equal(templateEditorEligibility(base).action,"adopt");
  assert.equal(templateEditorEligibility({...base,labels:{"net.unraid.docker.managed":"dockerman"}}).action,"edit");
  assert.equal(templateEditorEligibility({...base,labels:{"com.docker.compose.project":"stack","net.unraid.docker.managed":"dockerman"}}).action,"none");
  assert.equal(templateEditorEligibility({...base,labels:{"net.unraid.docker.managed":"other"}}).action,"none");
  assert.equal(templateEditorEligibility({...base,template:null}).action,"adopt");
  assert.equal(templateEditorEligibility({...base,repository:"different:latest"}).action,"none");
  assert.equal(templateEditorEligibility({...base,verifiedRuntimeMatch:false}).action,"none");
});

test("adoption generates a new template from exact runtime, redacts values, and flags unsupported runtime settings",()=>{
  const input={name:"media",repository:"ghcr.io/example/media:1.4",network:"bridge",
    labels:{"org.example.name":"Media"},environment:{API_TOKEN:"private-example"},
    ports:[{container:"8080",host:"8090",protocol:"tcp" as const}],
    mounts:[{source:"/mnt/user/media",destination:"/media",readOnly:true,kind:"bind" as const}],
    devices:[],unrepresented:[]};
  const result=makeAdoptionDraft(input);
  assert.equal(result.view.rows.find(r=>r.target==="8080")?.value,"8090");
  assert.equal(result.view.rows.find(r=>r.target==="/media")?.mode,"ro");
  assert.equal(result.view.rows.find(r=>r.target==="API_TOKEN")?.value,null);
  assert.ok(result.xml.includes("private-example"));
  assert.ok(!JSON.stringify(result.view).includes("private-example"));
  assert.equal(result.requiresEquivalenceCheck,true);
  assert.deepEqual(result.warnings,[]);
  const blocked=makeAdoptionDraft({...input,ports:[{...input.ports[0],hostIp:"127.0.0.1"}],unrepresented:["Custom entrypoint"]});
  assert.equal(blocked.warnings.length,2);
  assert.throws(()=>makeAdoptionDraft({...input,labels:{"com.docker.compose.service":"media"}}),/Compose/);
});

test("repository change and typed port/path additions/removal preserve unrelated XML and secrets",()=>{
  const original=readTemplateView(syntheticEditorXml);
  const plan=planTemplatePatch(syntheticEditorXml,[
    {kind:"repository",value:"ghcr.io/example/media:1.5"},
    {kind:"add",type:"Port",target:"9090",value:"9091",mode:"udp",name:"Port 9090"},
    {kind:"add",type:"Path",target:"/archive",value:"/mnt/user/archive",mode:"ro",name:"Archive"},
    {kind:"remove",type:"Path",target:"/media"},
  ],original.revision);
  const result=readTemplateView(plan.xml);
  assert.equal(result.repository,"ghcr.io/example/media:1.5");
  assert.equal(result.rows.find(r=>r.target==="9090")?.mode,"udp");
  assert.equal(result.rows.find(r=>r.target==="/archive")?.value,"/mnt/user/archive");
  assert.equal(result.rows.find(r=>r.target==="/media"),undefined);
  assert.ok(plan.xml.includes("<VendorSpecific xml:lang=\"en\"><Option foo=\"bar\">do not touch &amp; keep</Option></VendorSpecific>"));
  assert.ok(plan.xml.includes("synthetic-private-token"));
  assert.throws(()=>planTemplatePatch(syntheticEditorXml,[{kind:"add",type:"Port",target:"8080",value:"8081",name:"Duplicate"}]),/already exists/);
  assert.throws(()=>planTemplatePatch(syntheticEditorXml,[{kind:"repository",value:"invalid reference"}]),/Invalid image/);
});

test("same internal port may appear once per protocol; patches identify the selected protocol",()=>{
  const result=planTemplatePatch(syntheticEditorXml,[{kind:"add",type:"Port",target:"8080",mode:"udp",value:"5353",name:"UDP"}]);
  assert.equal(readTemplateView(result.xml).rows.filter(r=>r.type==="Port"&&r.target==="8080"&&r.editable).length,2);
  const changed=planTemplatePatch(result.xml,[{kind:"set",type:"Port",target:"8080",mode:"udp",value:"5354"}]);
  assert.equal(readTemplateView(changed.xml).rows.find(r=>r.target==="8080"&&r.mode==="tcp")?.value,"8090");
  assert.equal(readTemplateView(changed.xml).rows.find(r=>r.target==="8080"&&r.mode==="udp")?.value,"5354");
  assert.throws(()=>planTemplatePatch(result.xml,[{kind:"set",type:"Port",target:"8080",value:"9000"}]),/Ambiguous/);
});
