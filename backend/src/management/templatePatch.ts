import { createHash } from "node:crypto";
import { SaxesParser } from "saxes";

export type ConfigType = "Label" | "Variable" | "Path" | "Port" | "Device";
export type TemplateChange =
  | { kind: "repository"; value: string }
  | { kind: "set"; type: ConfigType; target: string; value: string; mode?: string }
  | {
      kind: "add";
      type: ConfigType;
      target: string;
      value: string;
      name: string;
      mode?: string;
      masked?: boolean;
    }
  | { kind: "remove"; type: ConfigType; target: string; mode?: string };

type Entry = {
  name: string;
  attrs: Record<string, string>;
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  selfClosing: boolean;
  text: string;
  complex: boolean;
};
type Edit = { start: number; end: number; replacement: string };
export type TemplateDiff = {
  field: string;
  operation: "set" | "add" | "remove";
  before: string | null;
  after: string | null;
  redacted: boolean;
};
export type TemplatePlan = {
  originalRevision: string;
  stagedRevision: string;
  diff: TemplateDiff[];
  xml: string;
};

export function templateRevision(xml: string) {
  return createHash("sha256").update(xml, "utf8").digest("hex");
}

/** Parse but never reserialize unrelated XML. The saxes character offsets let
 * changes modify only direct-child fields, even with comments, unknown tags,
 * non-ASCII text, escaped values, and unusual attribute formatting. */
function parseTemplate(xml: string) {
  const entries: Entry[] = [];
  let rootEnd = -1;
  let depth = 0;
  let current: Entry | null = null;
  let rootSeen = false;
  const parser = new SaxesParser({ xmlns: false });
  parser.on("doctype", () => {
    throw new Error("DOCTYPE is not supported in a container template");
  });
  parser.on("error", () => {
    throw new Error("Invalid container template XML");
  });
  parser.on("opentag", (tag) => {
    const start = xml.lastIndexOf("<", parser.position - 1);
    if (depth === 0) {
      if (rootSeen || tag.name !== "Container" || tag.isSelfClosing)
        throw new Error("Expected one Container root");
      rootSeen = true;
    } else if (depth === 1) {
      current = {
        name: tag.name,
        attrs: { ...tag.attributes },
        start,
        openEnd: parser.position,
        end: -1,
        closeStart: -1,
        selfClosing: tag.isSelfClosing,
        text: "",
        complex: false,
      };
    } else if (current) {
      current.complex = true;
    }
    depth++;
  });
  parser.on("text", (value) => {
    if (depth === 2 && current) current.text += value;
  });
  // Replacing a mixed-content node would discard annotations inside that node.
  for (const event of ["comment", "cdata", "processinginstruction"] as const) {
    parser.on(event, () => {
      if (depth >= 2 && current) current.complex = true;
    });
  }
  parser.on("closetag", (tag) => {
    depth--;
    if (depth === 1 && current) {
      current.end = parser.position;
      current.closeStart = current.selfClosing
        ? current.openEnd
        : xml.lastIndexOf("</", parser.position - 1);
      entries.push(current);
      current = null;
    } else if (depth === 0 && tag.name === "Container") {
      rootEnd = xml.lastIndexOf("</", parser.position - 1);
    }
  });
  parser.write(xml).close();
  if (!rootSeen || rootEnd < 0) throw new Error("Missing Container root");
  return { entries, rootEnd };
}

function escapeXml(value: string) {
  // Reject control characters XML 1.0 cannot represent; preserve CR and
  // newlines in values using entity references instead of normalization.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(value))
    throw new Error("Invalid control character in configuration value");
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\t", "&#9;");
}
const configTypes = new Set<ConfigType>(["Label", "Variable", "Path", "Port", "Device"]);
const extraFlags: Record<ConfigType, RegExp> = {
  Label: /(?:^|\s)(?:--label(?:-file)?(?:=|\s)|-l(?:=|\s))/,
  Variable: /(?:^|\s)(?:--env(?:-file)?(?:=|\s)|-e(?:=|\s))/,
  Path: /(?:^|\s)(?:--(?:volume|mount)(?:=|\s)|-v(?:=|\s))/,
  Port: /(?:^|\s)(?:--publish(?:=|\s)|-p(?:=|\s))/,
  Device: /(?:^|\s)--device(?:=|\s)/,
};
const secretName = /(?:pass(?:word)?|token|api.?key|auth|secret|credential|private.?key)/i;
function redact(type: ConfigType | undefined, target: string, entry?: Entry, masked = false) {
  return (
    masked ||
    type === "Variable" ||
    secretName.test(target) ||
    entry?.attrs.Mask?.toLowerCase() === "true"
  );
}
function shown(value: string | null, hidden: boolean) {
  return hidden && value !== null ? "[redacted]" : value;
}
function replaceText(xml: string, entry: Entry, value: string): Edit {
  if (entry.complex) throw new Error("Target has mixed XML content; refusing to overwrite it");
  const encoded = escapeXml(value);
  if (entry.selfClosing) {
    const end = entry.openEnd;
    if (xml.slice(end - 2, end) !== "/>") throw new Error("Unexpected self-closing tag");
    return { start: end - 2, end, replacement: ">" + encoded + "</" + entry.name + ">" };
  }
  return { start: entry.openEnd, end: entry.closeStart, replacement: encoded };
}

/** Calculate the narrow diff on the exact source revision. No template is
 * regenerated from Docker inspect, so unmapped fields remain byte-for-byte. */
export function planTemplatePatch(
  xml: string,
  changes: TemplateChange[],
  expectedRevision?: string,
): TemplatePlan {
  const originalRevision = templateRevision(xml);
  if (expectedRevision !== undefined && originalRevision !== expectedRevision)
    throw new Error("Template revision changed; request a new preview");
  const { entries, rootEnd } = parseTemplate(xml);
  const seen = new Set<string>();
  const edits: Edit[] = [];
  const diff: TemplateDiff[] = [];
  const additions: string[] = [];
  for (const change of changes) {
    const isRepo = change.kind === "repository";
    if (!isRepo && (!configTypes.has(change.type) || !change.target.trim()))
      throw new Error("Invalid configuration target");
    const qualifier = !isRepo&&change.type==="Port"&&change.mode ? "/"+change.mode : "";
    const key = isRepo ? "Repository" : change.type + ":" + change.target + qualifier;
    if (seen.has(key)) throw new Error("Duplicate patch target: " + key);
    seen.add(key);
    const matches = entries.filter((entry) =>
      isRepo
        ? entry.name === "Repository"
        : entry.name === "Config" &&
          entry.attrs.Type === change.type &&
          entry.attrs.Target === change.target && (!qualifier || (entry.attrs.Mode || "tcp") === change.mode),
    );
    if (matches.length > 1) throw new Error("Ambiguous template field: " + key);
    const entry = matches[0];
    const hidden =
      !isRepo &&
      redact(change.type, change.target, entry, change.kind === "add" && change.masked === true);
    const extra = entries
      .filter((e) => e.name === "ExtraParams")
      .map((e) => e.text)
      .join(" ");
    if (
      !isRepo &&
      extraFlags[change.type].test(extra) &&
      (change.kind === "add" || extra.includes(change.target))
    ) {
      throw new Error(
        "ExtraParams may contain a conflicting " +
          change.type +
          " flag; review that target manually",
      );
    }
    if (change.kind === "add") {
      if (entry) throw new Error("Configuration target already exists: " + key);
      additions.push(
        '  <Config Name="' +
          escapeXml(change.name) +
          '" Target="' +
          escapeXml(change.target) +
          '" Default="" Mode="' +
          escapeXml(change.mode ?? "") +
          '" Description="" Type="' +
          change.type +
          '" Display="advanced" Required="false" Mask="' +
          (change.masked ? "true" : "false") +
          '">' +
          escapeXml(change.value) +
          "</Config>",
      );
      diff.push({
        field: key,
        operation: "add",
        before: null,
        after: shown(change.value, hidden),
        redacted: hidden,
      });
    } else {
      if (!entry) throw new Error("Configuration target not found: " + key);
      if (entry.complex)
        throw new Error("Target has mixed XML content; refusing to overwrite it: " + key);
      if (change.kind === "remove") {
        edits.push({ start: entry.start, end: entry.end, replacement: "" });
        diff.push({
          field: key,
          operation: "remove",
          before: shown(entry.text, hidden),
          after: null,
          redacted: hidden,
        });
      } else {
        if (isRepo && (!change.value.trim() || /\s|[<>"'\x00-\x1f]/.test(change.value)))
          throw new Error("Invalid image repository reference");
        if (entry.text === change.value && !entry.selfClosing) continue;
        edits.push(replaceText(xml, entry, change.value));
        diff.push({
          field: key,
          operation: "set",
          before: shown(entry.text, hidden),
          after: shown(change.value, hidden),
          redacted: hidden,
        });
      }
    }
  }
  if (additions.length) {
    // Insert before the closing root, preserving the original bytes incl. its
    // original whitespace/indentation, rather than reprinting the document.
    const eol = xml.includes("\r\n") ? "\r\n" : "\n";
    edits.push({
      start: rootEnd,
      end: rootEnd,
      replacement: (xml[rootEnd - 1] === "\n" ? "" : eol) + additions.join(eol) + eol,
    });
  }
  let staged = xml;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    staged = staged.slice(0, edit.start) + edit.replacement + staged.slice(edit.end);
  }
  parseTemplate(staged);
  return { originalRevision, stagedRevision: templateRevision(staged), diff, xml: staged };
}

/** Redacted editor projection. Keep raw XML and all masked values server-side.
 * An opaque revision binds any subsequent patch to the exact source bytes. */
export function readTemplateView(xml: string) {
  const { entries } = parseTemplate(xml);
  const text = (name: string) => {
    const matches = entries.filter(e => e.name === name && !e.complex);
    return matches.length === 1 ? matches[0].text : null;
  };
  const rows = entries.filter(e => e.name === "Config").flatMap(entry => {
    const type = entry.attrs.Type as ConfigType;
    const target = entry.attrs.Target;
    if (!configTypes.has(type) || !target) return [];
    const masked = redact(type, target, entry);
    const unique = entries.filter(e => e.name === "Config" && e.attrs.Type === type && e.attrs.Target === target && (type!=="Port"||(e.attrs.Mode||"tcp")===(entry.attrs.Mode||"tcp"))).length === 1;
    return [{
      type, target, name: entry.attrs.Name || target,
      mode: entry.attrs.Mode || "",
      value: masked ? null : entry.text,
      masked,
      advanced: /^(advanced|hidden)/.test(entry.attrs.Display ?? ""),
      required: entry.attrs.Required?.toLowerCase() === "true",
      editable: unique && !entry.complex && !["Device"].includes(type) && entry.attrs.Display!=="hidden" && !target.startsWith("net.unraid.docker."),
    }];
  });
  return {
    revision: templateRevision(xml),
    name: text("Name"),
    repository: text("Repository"),
    network: text("Network"),
    preservedExtraParameters: entries.some(e => e.name === "ExtraParams" && !!e.text),
    rows,
  };
}


export type AdoptionRuntime = {
  name: string;
  repository: string;
  network: string;
  labels: Record<string,string>;
  environment: Record<string,string>;
  ports: { container: string; host: string; protocol: "tcp" | "udp"; hostIp?: string }[];
  mounts: { source: string; destination: string; readOnly: boolean; kind: "bind" | "volume" | "tmpfs" }[];
  devices: { source: string; destination: string; permissions: string }[];
  /** Description of actual runtime configuration not expressible by this
   * generator. The live inspect adapter must exhaustively account for fields,
   * including Config/HostConfig/networks, before claiming equivalence. */
  unrepresented: string[];
  extraParameters?: string;
  privileged?: boolean;
};

export function templateEditorEligibility(input: {
  name: string; repository: string; labels: Record<string,string>;
  template: ReturnType<typeof readTemplateView> | null; verifiedRuntimeMatch: boolean;
}) {
  if ("com.docker.compose.project" in input.labels || "com.docker.compose.service" in input.labels)
    return { action: "none" as const, reason: "Managed by Docker Compose" };
  const manager = input.labels["net.unraid.docker.managed"];
  if (manager && manager !== "dockerman")
    return { action: "none" as const, reason: "Managed by another container tool" };
  if (input.template && (input.template.name !== input.name || input.template.repository !== input.repository))
    return { action: "none" as const, reason: "Existing saved template does not match this container" };
  if (manager === "dockerman") {
    if (!input.template || !input.verifiedRuntimeMatch)
      return { action: "none" as const, reason: "Matching saved template needs review" };
    return { action: "edit" as const, reason: null };
  }
  if (input.template && !input.verifiedRuntimeMatch)
    return { action: "none" as const, reason: "Existing saved template needs review; will not overwrite it" };
  return { action: "adopt" as const, reason: null };
}

/** Generate a draft only. This never writes files or invokes Docker. The
 * opaque private XML stays on the server; the view is safe for the editor.
 * A live adapter must independently prove native XML-to-runtime equivalence,
 * not trust this projection or a client-provided 'verified' flag. */
export function makeAdoptionDraft(runtime: AdoptionRuntime) {
  const eligibility=templateEditorEligibility({
    name:runtime.name,repository:runtime.repository,labels:runtime.labels,
    template:null,verifiedRuntimeMatch:false,
  });
  if(eligibility.action!=="adopt") throw new Error(eligibility.reason ?? "Container cannot be adopted");
  const warnings=[...runtime.unrepresented];
  const configs: {type:ConfigType;name:string;target:string;value:string;mode?:string}[]=[];
  for(const p of runtime.ports) {
    if (p.hostIp && !["0.0.0.0","::"].includes(p.hostIp)) warnings.push("Port "+p.container+" has a host-address-specific binding; review native representation.");
    configs.push({type:"Port",name:"Port "+p.container,target:p.container,value:p.host,mode:p.protocol});
  }
  for(const m of runtime.mounts) {
    if(m.kind!=="bind" || !m.source.startsWith("/")) {
      warnings.push("Mount "+m.destination+" uses "+m.kind+"; review native representation.");
      continue;
    }
    configs.push({type:"Path",name:m.destination,target:m.destination,value:m.source,mode:m.readOnly?"ro":"rw"});
  }
  for(const [target,value] of Object.entries(runtime.environment))
    configs.push({type:"Variable",name:target,target,value});
  for(const [target,value] of Object.entries(runtime.labels))
    configs.push({type:"Label",name:target,target,value});
  for(const d of runtime.devices) {
    if(d.source!==d.destination || d.permissions!=="rwm") warnings.push("Device "+d.destination+" has a custom mapping or permissions; review native representation.");
    configs.push({type:"Device",name:d.destination,target:d.destination,value:d.source});
  }
  const keys=new Set<string>();
  for(const c of configs) {
    const key=c.type+":"+c.target+(c.type==="Port"?"/"+(c.mode||"tcp"):"");
    if(keys.has(key))warnings.push("Repeated configuration target "+key+" requires review.");
    keys.add(key);
  }
  const tag=(name:string,value:string)=>"  <"+name+">"+escapeXml(value)+"</"+name+">";
  const lines=[
    '<?xml version="1.0"?>',
    '<Container version="2">',
    tag("Name",runtime.name),tag("Repository",runtime.repository),tag("Network",runtime.network),tag("Privileged",runtime.privileged?"true":"false"),tag("ExtraParams",runtime.extraParameters??""),
    ...configs.map(c=>'  <Config Name="'+escapeXml(c.name)+'" Target="'+escapeXml(c.target)+'" Default="" Mode="'+escapeXml(c.mode??"")+'" Description="" Type="'+c.type+'" Display="'+(c.type==="Label"||c.type==="Device"||secretName.test(c.target)?"advanced":"always")+'" Required="false" Mask="'+(c.type==="Variable"||secretName.test(c.target)?"true":"false")+'">'+escapeXml(c.value)+'</Config>'),
    '</Container>',
  ];
  const xml=lines.join("\n")+"\n";
  return { xml, view:readTemplateView(xml), warnings:[...new Set(warnings)], requiresEquivalenceCheck:true as const };
}

/** A change to an existing typed field must refer to the current runtime value.
 * Check privately: never return old environment values to the browser. */
export function validateTemplateRuntimeChanges(xml:string,runtime:AdoptionRuntime,changes:TemplateChange[]){
  const {entries}=parseTemplate(xml);
  for(const c of changes){
    if(c.kind==="repository"||c.kind==="add")continue;
    const row=entries.filter(e=>e.name==="Config"&&e.attrs.Type===c.type&&e.attrs.Target===c.target&&(c.type!=="Port"||!c.mode||(e.attrs.Mode||"tcp")===c.mode));
    if(row.length!==1)throw new Error("Template target is ambiguous");
    const expected=row[0].text;
    let matches=false;
    if(c.type==="Port"){
      const p=runtime.ports.filter(p=>p.container===c.target&&p.protocol===(row[0].attrs.Mode||"tcp"));
      matches=p.length===1&&p[0].host===expected&&p[0].protocol===(row[0].attrs.Mode||"tcp");
    }else if(c.type==="Path"){
      const p=runtime.mounts.filter(m=>m.destination===c.target);
      matches=p.length===1&&p[0].kind==="bind"&&p[0].source===expected&&p[0].readOnly===(row[0].attrs.Mode||"rw").startsWith("ro");
    }else if(c.type==="Variable")matches=runtime.environment[c.target]===expected;
    else if(c.type==="Label")matches=runtime.labels[c.target]===expected;
    if(!matches)throw new Error("Template field differs from live container; reopen in native Unraid");
  }
}
