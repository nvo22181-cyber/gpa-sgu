const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const elements = {};
function element(id) {
  return elements[id] ??= {
    setAttribute() {}, dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(event, callback) { this[event] = callback; },
    querySelectorAll: () => [],
    querySelector: element,
    click() {}
  };
}

let blob, alerts = 0, approve = true;
const storage = new Map();
const context = {
  window: { PROGRAMS: { test: { major: "Test", blocks: [] } }, addEventListener() {} },
  document: {
    querySelector: element, querySelectorAll: () => [],
    documentElement: element("html"), addEventListener() {},
    createElement: () => ({ click() {} })
  },
  localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  location: { search: "" }, URLSearchParams, structuredClone, Blob,
  URL: { createObjectURL(b) { blob = b; return "blob:test"; }, revokeObjectURL() {} },
  confirm: () => approve, alert: () => alerts++
};

// Exercise the real event handlers without rendering the course catalogue.
const source = fs.readFileSync("app.js", "utf8");
vm.runInNewContext(source.slice(0, source.lastIndexOf("  bind();")) + `
  refreshRows = renderPredict = renderImprove = () => {};
  bind();
  renderProgram();
})();`, context);

async function download(id = "#btnBackup") {
  blob = null;
  elements[id].click();
  return JSON.parse(await blob.text());
}
function restore(data) {
  return elements["#fileImport"].change({ target: { files: [new Blob([JSON.stringify(data)])] } });
}

async function test() {
  await restore({ scores: { 861301: 7 }, target: "3.6", includeF: true });
  const single = await download("#btnExport");
  assert.equal(single.scores[861301], 7);
  assert.equal(single.sheets, undefined);
  const backup = await download();
  backup.sheets.items.push({ id: "second", name: "Bảng thử", data: { ...single, scores: { 861301: 9 } } });
  backup.sheets.activeId = "second";
  await restore(backup);
  assert.deepEqual(await download(), backup);
  assert.equal(elements["#sheetSelect"].value, "second");
  assert.equal(elements["#includeF"].checked, true);
  assert.equal(elements["#target"].value, "3.6");
  assert.deepEqual(JSON.parse(storage.get("gpa-sgu-test-2428:sheets")), backup.sheets);

  approve = false;
  await restore({ ...backup, sheets: { ...backup.sheets, activeId: "main" } });
  approve = true;
  await restore({ ...backup, majorId: "other" });
  for (const change of [
    s => s.items.push(s.items[0]), s => s.activeId = "missing",
    s => s.items[0].data.scores = [], s => s.items = []
  ]) {
    const bad = structuredClone(backup);
    change(bad.sheets);
    await restore(bad);
  }
  assert.equal(alerts, 5);
  assert.deepEqual(await download(), backup);
  await restore({ scores: { 861301: 6 } });
  const after = (await download()).sheets.items;
  assert.deepEqual(after.map(s => s.data.scores[861301]), [7, 6]);
  console.log("PASS backup, restore, cancellation, validation and legacy import");
}
test();
