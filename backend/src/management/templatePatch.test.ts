import test from "node:test";
import assert from "node:assert/strict";
import { planTemplatePatch, templateRevision } from "./templatePatch.js";

const original = `<?xml version='1.0'?>
<Container version='2'>
  <!-- keep this exact 😀 -->
  <Name>score-fixture</Name>
  <Repository>registry.test/team/score:old</Repository>
  <ExtraParams>--label foo=bar</ExtraParams>
  <Config  Type='Label' Target='com.example.route' Name="Route" Mode=''>/old</Config>
  <Config Type="Label" Target="other" Name="keep">keep &amp; retain</Config>
  <Config Type="Variable" Target="PASSWORD" Mask="true">secret-fixture</Config>
  <Config Type="Path" Target="/data" Mode="rw">/fixture/data</Config>
  <FutureUnknown a='b'><Nested>unchanged</Nested></FutureUnknown>
</Container>
`;
test("patch changes only exact requested fields, even preserving unknown elements, attributes, comments and labels", () => {
  const plan = planTemplatePatch(original, [
    { kind: "repository", value: "registry.test/team/score@sha256:" + "a".repeat(64) },
    { kind: "set", type: "Label", target: "com.example.route", value: "/new?x=1&y=<2" },
  ]);
  const expected = original
    .replace("registry.test/team/score:old", "registry.test/team/score@sha256:" + "a".repeat(64))
    .replace(">/old</Config>", ">/new?x=1&amp;y=&lt;2</Config>");
  assert.equal(plan.xml, expected);
  assert.equal(plan.originalRevision, templateRevision(original));
  assert.equal(plan.stagedRevision, templateRevision(expected));
  assert.deepEqual(
    plan.diff.map((d) => d.field),
    ["Repository", "Label:com.example.route"],
  );
  assert.ok(!JSON.stringify(plan.diff).includes("secret-fixture"));
  assert.throws(
    () =>
      planTemplatePatch(
        original + "\n",
        [{ kind: "repository", value: "registry.test/new" }],
        plan.originalRevision,
      ),
    /revision/,
  );
});
test("self-closing field, whitespace, masked secrets and explicit removals", () => {
  const xml =
    '<Container>\r\n<Config Type="Variable" Target="X" Default="fallback" Mask="true"/>\r\n<Config Type="Label" Target="Y">Y</Config>\r\n</Container>';
  const plan = planTemplatePatch(xml, [
    { kind: "set", type: "Variable", target: "X", value: "new\nsecret" },
    { kind: "remove", type: "Label", target: "Y" },
  ]);
  assert.equal(
    plan.xml,
    '<Container>\r\n<Config Type="Variable" Target="X" Default="fallback" Mask="true">new&#10;secret</Config>\r\n\r\n</Container>',
  );
  assert.equal(plan.diff[0].after, "[redacted]");
  assert.equal(plan.diff[1].operation, "remove");
});
test("add only explicit fields; reject existing duplicate targets, arbitrary flags and malformed XML", () => {
  const xml = "<Container>\n<Repository>image:tag</Repository>\n</Container>";
  const plan = planTemplatePatch(xml, [
    { kind: "add", type: "Label", target: "x", name: "X", value: "A & B" },
  ]);
  assert.ok(plan.xml.startsWith(xml.slice(0, xml.indexOf("</Container>"))));
  assert.ok(plan.xml.includes('Target="x"'));
  assert.ok(plan.xml.includes(">A &amp; B</Config>"));
  assert.throws(
    () =>
      planTemplatePatch(plan.xml, [
        { kind: "add", type: "Label", target: "x", name: "X", value: "B" },
      ]),
    /already exists/,
  );
  assert.throws(
    () =>
      planTemplatePatch(original, [
        { kind: "add", type: "Label", target: "x", name: "X", value: "B" },
      ]),
    /ExtraParams/,
  );
  const duplicate =
    '<Container><Config Type="Label" Target="x">1</Config><Config Type="Label" Target="x">2</Config></Container>';
  assert.throws(
    () => planTemplatePatch(duplicate, [{ kind: "set", type: "Label", target: "x", value: "3" }]),
    /Ambiguous/,
  );
  assert.throws(
    () =>
      planTemplatePatch(
        "<!DOCTYPE Container><Container><Repository>old</Repository></Container>",
        [],
      ),
    /DOCTYPE/,
  );
  assert.throws(
    () =>
      planTemplatePatch("<Container><Repository>old<!-- keep --></Repository></Container>", [
        { kind: "repository", value: "new" },
      ]),
    /mixed XML/,
  );
});
