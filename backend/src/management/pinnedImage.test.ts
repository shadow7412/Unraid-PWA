import test from "node:test";
import assert from "node:assert/strict";
import {createGraphqlClient} from "./dockerManagement.js";
test("local native API exception is explicit and confined to loopback", () => {
 assert.doesNotThrow(()=>createGraphqlClient("http://127.0.0.1:8000","fixture",fetch,true));
 assert.throws(()=>createGraphqlClient("http://127.0.0.1:8000","fixture"));
 assert.throws(()=>createGraphqlClient("http://example.test","fixture",fetch,true));
});
