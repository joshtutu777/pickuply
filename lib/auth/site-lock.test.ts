import assert from "node:assert/strict";
import test from "node:test";
import { hostBlocked, siteLockBlocks } from "./site-lock";

test("an empty site lock leaves every path open", () => {
  assert.equal(siteLockBlocks({ lock: undefined, pathname: "/", header: null }), false);
  assert.equal(siteLockBlocks({ lock: "   ", pathname: "/request", header: null }), false);
});

test("a host list closes every other public host and leaves loopback and health open", () => {
  const allowed = "pickuplyapp.com,www.pickuplyapp.com";
  assert.equal(hostBlocked({ allowed: undefined, host: "pickuply-z9czf.ondigitalocean.app", pathname: "/" }), false);
  assert.equal(hostBlocked({ allowed, host: "pickuplyapp.com", pathname: "/request" }), false);
  assert.equal(hostBlocked({ allowed, host: "www.pickuplyapp.com:443", pathname: "/" }), false);
  assert.equal(hostBlocked({ allowed, host: "pickuply-z9czf.ondigitalocean.app", pathname: "/" }), true);
  assert.equal(hostBlocked({ allowed, host: "pickuply-z9czf.ondigitalocean.app", pathname: "/api/cron/sms" }), true);
  assert.equal(hostBlocked({ allowed, host: "pickuply-z9czf.ondigitalocean.app", pathname: "/api/health" }), false);
  assert.equal(hostBlocked({ allowed, host: "127.0.0.1:8080", pathname: "/api/cron/sms" }), false);
});

test("the health check stays open and other paths need the header", () => {
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/api/health", header: null }), false);
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/", header: null }), true);
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/", header: "temporary" }), false);
  assert.equal(siteLockBlocks({ lock: "temporary", pathname: "/", header: "temporary-other" }), true);
});
