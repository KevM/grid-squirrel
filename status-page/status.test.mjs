import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = name => readFileSync(new URL("./public/" + name, import.meta.url), "utf8");
const html = read("index.html");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const ids = ["app", "signin", "tesla", "readings", "battery", "integrations"];
const updated = "2030-01-01T12:00:00Z";
const until = "2030-01-01T13:00:00Z";
const notice = { state: "outage", message: "Example <b>text</b>", updated, until };

function load(notices) {
  const rows = ids.map(id => {
    const span = { dataset: {}, textContent: "Unverified" };
    const fields = { span, p: {}, small: {} };
    return { id, ...fields, querySelector: tag => fields[tag] };
  });
  let tick;
  let now = Date.parse(updated);
  const listeners = new Map();
  function addEventListener(name, callback) { listeners.set(name, callback); }
  const document = { querySelectorAll: () => rows, addEventListener };
  class Clock extends Date { static now() { return now; } }
  const window = { notices, addEventListener };
  vm.runInNewContext(script, {
    Date: Clock, window, document, setInterval(fn) { tick = fn; }
  });
  return {
    rows,
    advance(time, event) {
      now = Date.parse(time);
      if (event) listeners.get(event)();
      else tick();
    }
  };
}

test("six readable fallbacks, local assets only, empty release", () => {
  assert.deepEqual([...html.matchAll(/<article id="(\w+)"><h2>[^<]+<span>Unverified<\/span><\/h2><p><\/p><small><\/small><\/article>/g)]
    .map(match => match[1]), ids);
  assert.match(html, /aria-live="polite"/);
  assert.deepEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]), ["notices.js"]);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|url\(|@import/);
  const window = {};
  vm.runInNewContext(read("notices.js"), { window });
  assert.equal(Object.keys(window.notices).length, 0);
});

test("missing, invalid, future and expired notices stay unverified", () => {
  for (const patch of [null, { state: "constructor" }, { message: " " }, { message: 3 },
    { updated: "2030-01-01T12:01:00Z" }, { until: updated }, { until: "2030-02-30T12:00:00Z" },
    { updated: "yesterday" }, { until: null }]) {
    const { rows } = load(patch && { app: { ...notice, ...patch } });
    assert.ok(rows.every(row => row.span.textContent === "Unverified" && !row.p.textContent));
  }
  assert.ok(load().rows.every(row => row.span.textContent === "Unverified"));
});

test("every component supports independent updates and expires on an open page", () => {
  for (const id of ids) {
    for (const state of ["maintenance", "outage", "recovered", "operational"]) {
      const { rows, advance } = load({ [id]: { ...notice, state } });
      const row = rows.find(item => item.id === id);
      assert.equal(row.span.textContent.toLowerCase(), state);
      assert.equal(row.p.textContent, notice.message);
      assert.match(row.small.textContent, /12:00 UTC.*13:00 UTC/);
      assert.ok(rows.filter(item => item !== row).every(item => item.span.textContent === "Unverified"));
      advance(until);
      assert.equal(row.span.textContent, "Unverified");
      assert.equal(row.p.textContent + row.small.textContent, "");
    }
  }
});

test("partial recovery preserves a concurrent outage through independent expiry", () => {
  const notices = Object.fromEntries(ids.map(id => [id, { ...notice, message: id }]));
  for (const id of ids) {
    const snapshot = { ...notices, [id]: {
      ...notice, state: "recovered", message: "Checked", until: "2030-01-01T12:30:00Z"
    } };
    const { rows, advance } = load(snapshot);
    const recovered = rows.find(row => row.id === id);
    assert.equal(recovered.span.textContent, "Recovered");
    assert.equal(recovered.p.textContent, "Checked");
    advance(snapshot[id].until);
    assert.equal(recovered.span.textContent, "Unverified");
    assert.ok(rows.filter(row => row !== recovered).every(row =>
      row.span.textContent === "Outage" && row.p.textContent === row.id));
  }
});

test("returning after suspended timers clears stale recovery without waiting for a tick", () => {
  for (const event of ["pageshow", "visibilitychange"]) {
    const { rows, advance } = load({
      signin: { ...notice, state: "recovered", until: "2030-01-01T12:30:00Z" },
      app: notice
    });
    const signin = rows.find(row => row.id === "signin");
    assert.equal(signin.span.textContent, "Recovered");
    advance("2030-01-01T12:31:00Z", event);
    assert.equal(signin.span.textContent, "Unverified");
    assert.equal(signin.p.textContent + signin.small.textContent, "");
    assert.equal(rows.find(row => row.id === "app").span.textContent, "Outage");
  }
});
