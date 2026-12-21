import assert from "node:assert/strict";
import test from "node:test";
import { accountSearchFilter, matchesAccountQuery, normalizeAccountQuery } from "./account-search";

const jason = {
  fullName: "Jason White",
  firstName: "Jason",
  lastName: "White",
  email: "Jason.White@example.com",
  phone: "+14045550188",
};

test("account search ignores case and extra spaces", () => {
  assert.equal(normalizeAccountQuery("  Jason   White ").text, "Jason White");
  assert.equal(matchesAccountQuery("jason", jason), true);
  assert.equal(matchesAccountQuery("WHITE", jason), true);
  assert.equal(matchesAccountQuery("  jason   white ", jason), true);
  assert.equal(matchesAccountQuery("white jason", jason), true);
});

test("account search matches email and phone formats", () => {
  assert.equal(matchesAccountQuery("jason.white@", jason), true);
  assert.equal(matchesAccountQuery("(404) 555-0188", jason), true);
  assert.equal(matchesAccountQuery("4045550188", jason), true);
  assert.equal(matchesAccountQuery("999", jason), false);
});

test("account search filter covers name, email, and phone digits", () => {
  const filter = accountSearchFilter(normalizeAccountQuery("Jason White"));
  assert.match(filter ?? "", /full_name\.ilike\."%Jason White%"/);
  assert.match(filter ?? "", /email\.ilike\."%Jason White%"/);
  assert.match(filter ?? "", /and\(or\(full_name\.ilike\."%jason%",first_name\.ilike\."%jason%",last_name\.ilike\."%jason%"\),or\(full_name\.ilike\."%white%",first_name\.ilike\."%white%",last_name\.ilike\."%white%"\)\)/);
  const phone = accountSearchFilter(normalizeAccountQuery("(404) 555-0188"));
  assert.match(phone ?? "", /phone\.ilike\."%4045550188%"/);
});
