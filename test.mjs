import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const html = read("index.html");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const official = "https://yunongdai2005.github.io/github-pages-text-classifier/";
const fork = "https://someone-else.github.io/github-pages-text-classifier/";
const demoId = html.match(/const DEMO_TASK_ID = "([^"]+)";/)[1];

// Run the inline application against a small DOM and a network-free SDK.
function page(url = official, { id = "", run, offline = false } = {}) {
  const elements = Object.fromEntries(Array.from(html.matchAll(/ id="([^"]+)"/g),
    ([, key]) => [key, { hidden: true, focus() { this.focused = true; } }]));
  const { note } = elements;
  note.defaultValue = note.value = html.match(/<textarea[^>]*>([^<]*)<\/textarea>/)[1];
  note.maxLength = 1200;
  const tags = Array.from(html.matchAll(/name="tag" value="([^"]+)"/g), ([, value]) => ({ value }));
  const samples = Array.from({ length: 4 }, () => ({ setAttribute() {} }));
  const connections = [], calls = [], loads = [];
  const window = { matchMedia: () => ({ matches: false }) };
  const document = {
    getElementById: key => elements[key],
    querySelectorAll: selector => selector === "#samples button" ? samples : tags,
    createElement: () => ({}),
    head: {
      append(sdk) {
        loads.push(sdk.src);
        if (offline) return sdk.onerror(new Error("offline"));
        window.O4O2 = {
          connect(target) {
            connections.push(target);
            return { run(input, options) {
              calls.push({ input, options });
              return run ? run() : { outputText: " BUG " };
            } };
          }
        };
        sdk.onload();
      }
    }
  };
  const context = vm.createContext({
    document, window, location: new URL(url), AbortSignal, navigator: { clipboard: {} }
  });
  vm.runInContext(script.replace(/const TASK_ID = "[^"]*";/, 'const TASK_ID = "' + id + '";'), context);
  return { ...elements, tags, samples, connections, calls, loads,
    click: () => elements.suggest.onclick(), selected: () => tags.filter(t => t.checked).map(t => t.value),
    normalize: context.normalizeLabel };
}

test("official origin uses the public demo ID only on click", async () => {
  const p = page();
  assert.equal(p.loads.length, 0);
  assert.equal(p.suggest.hidden, false);
  await p.click();
  assert.deepEqual(p.connections, [demoId]);
  assert.deepEqual(p.loads, ["https://4o2.org/v1/4o2.js"]);
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].input, p.note.value);
  assert.equal(p.calls[0].options.autoAuthorize, false);
  assert.deepEqual(p.selected(), ["bug"]);
});

test("foreign origins and files stay manual even if the click handler is invoked", async () => {
  for (const url of [fork, "file:///index.html", "http://yunongdai2005.github.io/",
    "https://yunongdai2005.github.io:8080/", "https://yunongdai2005.github.io.example.org/",
    "https://localhost.example.org/"]) {
    const p = page(url);
    assert.ok(p.suggest.hidden && p.privacy.hidden && !p.setup.hidden);
    assert.match(p.command.textContent, /^npx --yes create-4o2@latest --where browser --labels bug,feature,question --task ".+"$/);
    await p.click();
    assert.equal(p.loads.length, 0);
    assert.equal(p.connections.length, 0);
    p.tags[2].onchange();
    assert.deepEqual(p.selected(), ["question"]);
  }
});

test("local development uses a sandbox, whitespace IDs are blank", async () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const p = page("http://" + host + ":8000/", { id: "   " });
    await p.click();
    assert.deepEqual(Object.keys(p.connections[0]), ["task"]);
    assert.match(p.connections[0].task, /bug.+feature.+question.+unknown/);
  }
});

test("a personal task overrides all defaults", async () => {
  for (const url of [fork, official, "http://localhost/"]) {
    const p = page(url, { id: "  my-task  " });
    await p.click();
    assert.deepEqual(p.connections, ["my-task"]);
  }
});

test("only whole, case-insensitive labels are accepted", () => {
  const { normalize } = page();
  for (const label of ["bug", "feature", "question"]) {
    assert.equal(normalize(" \n" + label.toUpperCase() + " "), label);
  }
  for (const input of [null, {}, ["bug"], "", "unknown", "bug.", "feature or question", "Sure! Bug", "billing"]) {
    assert.equal(normalize(input), "unknown");
  }
});

test("unclear, neutral, offline, capped and unavailable results leave manual controls usable", async () => {
  for (const options of [
    { run: () => ({ outputText: "unknown" }) },
    { run: () => ({ outputText: "bug", neutralFallback: true }) },
    { run: () => Promise.reject({ code: "label_mismatch" }) },
    { offline: true },
    ...[429, 503].map(status => ({ run: () => Promise.reject({ status }) }))
  ]) {
    const p = page(official, options);
    const before = p.note.value;
    await p.click();
    assert.deepEqual(p.selected(), []);
    assert.equal(p.suggest.disabled, false);
    assert.equal(p.note.value, before);
    assert.match(p.status.textContent, /by hand/);
    p.tags[1].onchange();
    assert.deepEqual(p.selected(), ["feature"]);
  }
});

test("later manual selections and edits win over replies, repeated clicks do not send twice", async () => {
  for (const edit of [true, false]) {
    let finish, started;
    const ready = new Promise(resolve => { started = resolve; });
    const p = page(official, { run: () => new Promise(resolve => { finish = resolve; started(); }) });
    const request = p.click();
    await ready;
    await p.click();
    if (edit) p.samples[1].onclick();
    else p.tags[2].onchange();
    finish({ outputText: "bug" });
    await request;
    assert.deepEqual(p.selected(), edit ? [] : ["question"]);
    assert.equal(p.calls.length, 1);
    assert.equal(p.suggest.disabled, false);
  }
});

test("the unclear sample and symbol-only input ask for detail without using a call", async () => {
  const p = page();
  p.samples[3].onclick();
  await p.click();
  assert.match(p.status.textContent, /Add a detail/);
  p.note.value = "???";
  p.note.oninput();
  await p.click();
  assert.deepEqual(p.selected(), []);
  assert.equal(p.loads.length, 0);
});

test("clearing a note clears its tag and prevents empty requests", async () => {
  const p = page();
  p.tags[0].onchange();
  p.clear.onclick();
  await p.click();
  assert.deepEqual(p.selected(), []);
  assert.ok(p.note.focused && p.copy.hidden);
  assert.equal(p.loads.length, 0);
});

test("published files contain no private credentials or personal attribution", () => {
  const forbidden = String.fromCharCode(89, 117, 108, 105, 32, 68, 97, 105).toLowerCase();
  const secret = /(?:owner[_-]?token|run[_-]?key|api[_-]?key)["']?\s*[:=]\s*["']?[\w-]{12,}|Bearer\s+[\w.-]{16,}|(?:gh[pousr]_|github_pat_|sk-)[\w-]{16,}|\b[a-f0-9]{64}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
  for (const file of readdirSync(new URL(".", import.meta.url))) {
    if (file === ".git") continue;
    const content = read(file);
    assert.ok(!secret.test(content), "Possible credential in " + file);
    assert.ok(!content.toLowerCase().includes(forbidden), "Personal attribution in " + file);
  }
  assert.match(read("LICENSE"), /4O2 Contributors/);
});
