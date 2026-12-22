// The settings window: every setting shown there, wherever it's registered, has a place in core.js's layout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const scripts = new URL("../scripts/", import.meta.url);
const read = (file) => readFileSync(new URL(file, scripts), "utf8").replace(/\r\n/g, "\n");
const files = readdirSync(scripts, { recursive: true }).map(f => f.replaceAll("\\", "/")).filter(f => /\.m?js$/.test(f));

test("every setting is listed under a heading, once", () => {
  const layout = read("core.js").match(/const SETTINGS_LAYOUT = \[([\s\S]*?)\n\];/)[1];
  const listed = [...layout.matchAll(/keys: \[([^\]]*)\]/g)].flatMap(m => [...m[1].matchAll(/"(\w+)"/g)].map(k => k[1]));
  assert.equal(new Set(listed).size, listed.length);
  const shown = files.flatMap(file => read(file).split(/(?:game\.settings\.register(?:Menu)?\(\w+, |nativeToggle\((?="))/).slice(1)
    .filter(block => !/config:\s*false/.test(block.split(/\n\s*\}\);/)[0]))
    .map(block => block.match(/^"(\w+)"/)?.[1]).filter(Boolean));
  assert.ok(shown.includes("teleportRange") && shown.includes("persistentDamage") && shown.includes("saveAutomation"));
  assert.deepEqual(shown.filter(key => !listed.includes(key)), []);
});
