import assert from "node:assert/strict";
import test from "node:test";
import { siteLockBlocks } from "./site-lock";

test("an empty site lock leaves every path open", () => {
  assert.equal(siteLockBlocks({ lock: undefined, pathname: "/", header: null }), false);
  assert.equal(siteLockBlocks({ lock: "   ", pathname: "/request", header: null }), false);
});

test("the health check stays open and other paths need the header", () => {
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/api/health", header: null }), false);
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/", header: null }), true);
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/", header: "temporary" }), false);
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/", header: "temporary-other" }), true);
});
