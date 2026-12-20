import assert from "node:assert/strict";
import test from "node:test";
import { dataDomainForModule, dataDomainAllowsJsonEmergency } from "../src/core/database/data-domains.ts";

test("Ressort retains its own database owner when modules are collected together", () => {
  assert.equal(dataDomainForModule("app.ressortapp", "ressort"), "ressort");
  assert.equal(dataDomainForModule("app.ressortapp"), "ressort");
});

test("another app cannot request Ressort's private database", () => {
  assert.throws(() => dataDomainForModule("app.stueberlapp", "ressort"), /RESSORT_DATA_DOMAIN_DENIED/);
  assert.throws(() => dataDomainForModule("app.ressortapp", "stueberl"), /RESSORT_DATA_DOMAIN_DENIED/);
});

test("private personnel data cannot fall back to an unscoped JSON emergency store", () => {
  assert.equal(dataDomainAllowsJsonEmergency("ressort"), false);
});
