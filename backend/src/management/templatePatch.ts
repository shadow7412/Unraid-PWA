import { createHash } from "node:crypto";
import { SaxesParser } from "saxes";

export type ConfigType = "Label" | "Variable" | "Path" | "Port" | "Device";
export type TemplateChange =
  | { kind: "repository"; value: string }
  | { kind: "set"; type: ConfigType; target: string; value: string }
  | {
      kind: "add";
      type: ConfigType;
      target: string;
      value: string;
      name: string;
      mode?: string;
      masked?: boolean;
    }
  | { kind: "remove"; type: ConfigType; target: string };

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
    const key = isRepo ? "Repository" : change.type + ":" + change.target;
    if (seen.has(key)) throw new Error("Duplicate patch target: " + key);
    seen.add(key);
    const matches = entries.filter((entry) =>
      isRepo
        ? entry.name === "Repository"
        : entry.name === "Config" &&
          entry.attrs.Type === change.type &&
          entry.attrs.Target === change.target,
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
