import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mapArray, mapDocker, mapOverview, mapVms } from "./mappers.js";

describe("mappers", () => {
  it("maps overview safely with defaults", () => {
    const result = mapOverview({ info: { cpuUsage: 33.8, memoryUsage: 52.2 } });
    assert.equal(result.cpuPercent, 34);
    assert.equal(result.memoryPercent, 52);
    assert.equal(result.cpuModel, "Unknown CPU");
  });

  it("maps docker and computes summary", () => {
    const result = mapDocker({
      containers: [
        { id: "a", name: "A", image: "x", status: "running" },
        { id: "b", name: "B", image: "y", status: "stopped" },
      ],
    });
    assert.equal(result.summary.running, 1);
    assert.equal(result.summary.stopped, 1);
  });

  it("maps Compose projects only from a nonempty actual label without exposing arbitrary labels", () => {
    const result=mapDocker({docker:{containers:[
      {id:"a",names:["/worker"],labels:{"com.docker.compose.project":"mail-stack","private.fixture":"do not expose"}},
      {id:"b",names:["/mail-stack-guess"],labels:{"com.docker.compose.service":"proxy"}},
      {id:"c",labels:{"com.docker.compose.project":""}},
      {id:"d",labels:{"com.docker.compose.project":42}},
      {id:"e",labels:{"com.docker.compose.project":null}},
      {id:"f",labels:["mail-stack"]},
      {id:"g",labels:{"com.docker.compose.project":"  "}},
      {id:"h",labels:{"com.docker.compose.project":"mail_stack"}},
      {id:"i"},
    ]}});
    assert.deepEqual(result.containers.map(c=>c.composeProject),["mail-stack",undefined,undefined,undefined,undefined,undefined,undefined,"mail_stack",undefined]);
    assert.equal(JSON.stringify(result).includes("do not expose"),false);
    assert.equal(result.organizer,null);
  });

  it("preserves known and unknown autostart states", () => {
    const result = mapDocker({containers: [
      {id:"a",name:"A",autoStart:true}, {id:"b",name:"B",autoStart:false},
      {id:"c",name:"C"}, {id:"d",name:"D",autoStart:"false"}
    ]});
    assert.deepEqual(result.containers.map(c=>c.autoStart), [true,false,null,null]);
  });

  it("does not lose Docker containers when organizer metadata is unavailable", () => {
    const result = mapDocker({ docker: { containers: [{ id: "a", name: "A" }] } });
    assert.equal(result.organizer, null);
    assert.equal(result.containers.length, 1);
  });

  it("resolves native default-view folder hierarchy and sibling order, preserving unmatched containers", () => {
    const result = mapDocker({
      docker: {
        containers: [
          { id: "docker-a", names: ["/Alpha"], state: "RUNNING" },
          { id: "docker-b", names: ["/Beta"], state: "EXITED" },
          { id: "docker-c", names: ["/Gamma"], state: "RUNNING" },
          { id: "docker-d", names: ["/Delta"], state: "RUNNING" },
        ],
        organizer: { views: [
          { id: "alternate", rootId: "alternate-root", flatEntries: [] },
          { id: "default", rootId: "root", flatEntries: [
            { id: "root", type: "folder", name: "Root", parentId: null },
            { id: "b", type: "container", name: "Beta", parentId: "folder", position: 10, meta: { id: "docker-b" } },
            { id: "folder", type: "folder", name: "Services", parentId: "root", position: 0 },
            { id: "nested", type: "folder", name: "Media", parentId: "folder", position: 5 },
            { id: "a", type: "container", name: "Alpha", parentId: "nested", position: 0, meta: { id: "docker-a" } },
            { id: "stale", type: "container", name: "Alpha", parentId: "nested", position: 1, meta: { id: "missing" } },
            { id: "duplicate", type: "container", name: "Alpha", parentId: "nested", position: 2, meta: { id: "docker-a" } },
            { id: "c", type: "container", name: "Gamma", parentId: "root", position: 15, meta: { names: ["/Gamma"] } },
            { id: "orphan", type: "container", name: "Delta", parentId: "missing" },
            { id: "empty", type: "folder", name: "Empty", parentId: "root", position: 20 },
          ] },
        ] },
      },
    });
    assert.deepEqual(result.organizer, [
      { type: "folder", id: "folder", name: "Services", children: [
        { type: "folder", id: "nested", name: "Media", children: [
          { type: "container", containerId: "docker-a" },
        ] },
        { type: "container", containerId: "docker-b" },
      ] },
      { type: "container", containerId: "docker-c" },
      { type: "folder", id: "empty", name: "Empty", children: [] },
      { type: "container", containerId: "docker-d" },
    ]);
    assert.deepEqual(result.summary, { running: 3, stopped: 1 });
  });

  it("ignores malformed and disconnected organizer entries without dropping live containers", () => {
    const payload = { docker: { containers: [{ id: "a", name: "Alpha" }], organizer: {
      views: [{ id: "default", rootId: "root", flatEntries: [
        null, {}, { id: "loop1", type: "folder", name: "Loop 1", parentId: "loop2" },
        { id: "loop2", type: "folder", name: "Loop 2", parentId: "loop1" },
        { id: "a-entry", name: "Alpha", type: "container", parentId: "loop1" },
      ] }],
    } } };
    assert.deepEqual(mapDocker(payload).organizer, [{ type: "container", containerId: "a" }]);
  });

  it("clamps array usage percentage", () => {
    const result = mapArray({
      devices: [{ id: "disk1", usagePercent: 140 }],
    });
    assert.equal(result.devices[0].usagePercent, 100);
  });

  it("normalizes vm status", () => {
    const result = mapVms({
      vms: [{ id: "vm1", name: "VM1", status: "paused" }],
    });
    assert.equal(result.vms[0].status, "unknown");
  });
});
