// Session context card: drive the real main.js hooks against a temporary repository,
// then check that the view reads the location they reveal. No user projects or remotes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import plugin from "../main.js";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "fm-context-card-"));
const encoder = new TextEncoder();
// The same row limits PI-Desktop enforces before it renders a group.
const ROW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function assertHostRows(rows) {
  assert.ok(Array.isArray(rows) && rows.length <= 100);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ["detail", "id", "onSelect", "title"]);
    assert.match(row.id, ROW_ID);
    assert.ok(row.title.trim() && encoder.encode(row.title).length <= 256 && !/[\x00-\x1f\x7f]/.test(row.title), row.title);
    assert.ok(encoder.encode(row.detail).length <= 1024);
    assert.equal(row.onSelect, "openCommit");
  }
}

try {
  for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key)) delete process.env[key];
  process.env.HOME = process.env.USERPROFILE = process.env.XDG_CONFIG_HOME = tmp;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  const repo = join(tmp, "repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trimEnd();
  git("init", "--template=", "-q", "-b", "main");
  git("config", "user.name", "Card Tester");
  git("config", "user.email", "card@example.invalid");
  let ws = { projectId: "fixture", path: repo, sessionId: "s1", roots: [{ path: repo, primary: true }] };
  const reveals = [];
  const refreshes = [];
  globalThis.pi = {
    workspace: { get: async () => ws },
    session: { getActive: async () => ({ sessionId: "s1", projectPath: ws.path }) },
    plugin: { getSettings: async () => ({}), getDataPath: async () => tmp, setSettings: async () => {} },
    ui: {
      revealView: async (input) => { reveals.push(input); },
      refreshContextCard: async (id, sessionId) => { refreshes.push({ id, sessionId }); },
    },
  };
  await plugin.onLoad();
  const items = (input = {}) => plugin.onContextCardItems({ id: "history", sessionId: "s1", locale: "en", ...input });

  assert.deepEqual(await items(), [], "an unborn branch has no rows");
  for (let n = 0; n < 12; n++) {
    writeFileSync(join(repo, "file.txt"), `${n}\n`);
    git("add", "file.txt");
    git("commit", "-qm", n === 11 ? `长${"提交".repeat(200)}\ttail` : `Commit ${n}`);
  }
  const head = git("rev-parse", "HEAD");
  const rows = await items();
  assertHostRows(rows);
  assert.equal(rows.length, 10, "a preview needs only the latest commits");
  assert.equal(rows[0].id, head);
  assert.ok(rows[0].title.startsWith("长提交") && encoder.encode(rows[0].title).length > 200, "long subjects are cut on a character boundary");
  assert.match(rows[0].detail, new RegExp(`^${head.slice(0, 7)} · Card Tester · `));
  assert.equal(rows[1].title, "Commit 10");
  // Cached repeat read returns identical rows, and a new commit invalidates the cache.
  assert.deepEqual(await items(), rows, "cached history returns identical rows");
  writeFileSync(join(repo, "file.txt"), "13\n");
  git("add", "file.txt");
  git("commit", "-qm", "Commit 12");
  const head12 = git("rev-parse", "HEAD");
  const refreshedRows = await items();
  assert.equal(refreshedRows[0].id, head12, "new commit invalidates cached history");
  // Pre-aborted signal returns [] immediately.
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await plugin.onContextCardItems({ id: "history", sessionId: "s1", locale: "en" }, { signal: aborted.signal }), []);
  // Committing via fm.git.commit notifies the host context card to refresh.
  writeFileSync(join(repo, "file.txt"), "14\n");
  const statusRes = await plugin.onPanelInvoke("fm.git.changes", { workspacePath: ws.path, projectId: ws.projectId, rootPath: repo });
  assert.ok(statusRes.ok, JSON.stringify(statusRes));
  const stageRes = await plugin.onPanelInvoke("fm.git.stage", { workspacePath: ws.path, projectId: ws.projectId, rootPath: repo, path: "file.txt", revision: statusRes.revision });
  assert.ok(stageRes.ok, JSON.stringify(stageRes));
  const stagedStatus = await plugin.onPanelInvoke("fm.git.changes", { workspacePath: ws.path, projectId: ws.projectId, rootPath: repo });
  const commitRes = await plugin.onPanelInvoke("fm.git.commit", { workspacePath: ws.path, projectId: ws.projectId, rootPath: repo, message: "Panel commit", revision: stagedStatus.revision });
  assert.ok(commitRes.ok, JSON.stringify(commitRes));
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(refreshes.some((entry) => entry.id === "history" && entry.sessionId === "s1"), "commit notifies host context card");
  // External files cannot be deleted via fm.delete.
  const extTarget = join(tmp, "external-keep.txt");
  writeFileSync(extTarget, "keep");
  const delExt = await plugin.onPanelInvoke("fm.delete", { path: extTarget, external: true });
  assert.equal(delExt.ok, false);
  assert.equal(delExt.code, "INVALID_PATH");
  const headForAction = git("rev-parse", "HEAD");
  assert.deepEqual(await items({ id: "other" }), [], "only the declared group answers");
  assert.deepEqual(await items({ sessionId: "s2" }), [], "another session's checkout is never described");
  assert.deepEqual(await items({ locale: "not a locale" }).then((list) => list.length), 10, "an unusable locale still formats dates");

  git("checkout", "-q", "--detach", "HEAD~1");
  assert.deepEqual(await items(), [], "a detached HEAD has no branch history");
  git("checkout", "-q", "main");
  const plain = join(tmp, "plain");
  mkdirSync(plain);
  ws = { projectId: "plain", path: plain, sessionId: "s1", roots: [{ path: plain, primary: true }] };
  assert.deepEqual(await items(), [], "a folder without Git has no rows");
  ws = { projectId: "fixture", path: repo, sessionId: "s1", roots: [{ path: repo, primary: true }] };

  const act = (action, itemId) => plugin.onContextCardAction({ id: "history", sessionId: "s1", locale: "en", action, ...(itemId === undefined ? {} : { itemId }) });
  await act("openHistory");
  await act("openHistory");
  await act("openCommit", headForAction);
  await act("openCommit", "HEAD~1");
  await act("unknown");
  await plugin.onContextCardAction({ id: "other", sessionId: "s1", locale: "en", action: "openHistory" });
  assert.equal(reveals.length, 3, "only declared actions with valid selections reveal the view");
  assert.ok(reveals.every((input) => input.viewId === "manager" && input.sessionId === "s1"));
  assert.notEqual(reveals[0].location, reveals[1].location, "a repeated click is a new request");

  const dir = mkdtempSync(join(tmp, "view-"));
  const entry = join(dir, "entry.ts");
  writeFileSync(entry, `export * from ${JSON.stringify(join(here, "src", "lib", "hostOpen.ts"))};\nexport * from ${JSON.stringify(join(here, "src", "lib", "workspace.ts"))};\n`);
  await build({ entryPoints: [entry], bundle: true, format: "esm", platform: "node", outfile: join(dir, "host-open.mjs"), logLevel: "silent" });
  const { readGitHistoryRequest, watchWorkspace } = await import(pathToFileURL(join(dir, "host-open.mjs")).href);
  assert.deepEqual(readGitHistoryRequest(reveals[0].location), { commit: null });
  assert.deepEqual(readGitHistoryRequest(reveals[2].location), { commit: headForAction });
  // Verify watchWorkspace reacts immediately to workspace:changed and coalesces in-flight polls.
  const wsListeners = new Map();
  let getCount = 0;
  let releaseGet;
  const observed = [];
  const origWindow = globalThis.window;
  globalThis.window = {
    setInterval: () => 1,
    clearInterval: () => {},
    pluginBridge: {
      invoke: async (ch) => {
        if (ch === "workspace.get") {
          getCount++;
          return new Promise((resolve) => { releaseGet = resolve; });
        }
        return null;
      },
      on: (ev, cb) => { wsListeners.set(ev, cb); return () => wsListeners.delete(ev); },
    },
  };
  try {
    const stopWatch = watchWorkspace((next) => observed.push(next?.path ?? null));
    assert.equal(getCount, 1);
    wsListeners.get("workspace:changed")?.({ path: "/project-b", projectId: "b", roots: [{ path: "/project-b", primary: true }] });
    assert.deepEqual(observed, ["/project-b"], "workspace:changed pushes immediately without waiting for poll");
    releaseGet({ path: "/project-b", projectId: "b", roots: [{ path: "/project-b", primary: true }] });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(observed, ["/project-b"], "duplicate workspace from settled poll is ignored");
    stopWatch();
  } finally {
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
  }
  assert.deepEqual(readGitHistoryRequest("pi-file-manager:git/history?commit=HEAD"), { commit: null }, "only full object ids select a commit");
  for (const path of ["src/history.ts", "/tmp/pi-file-manager:git/history", "pi-file-manager:git/history-old", "C:\\repo\\a.txt"]) {
    assert.equal(readGitHistoryRequest(path), null, path);
  }
  console.log("ok   session context card: rows, scope, actions and view location");
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
