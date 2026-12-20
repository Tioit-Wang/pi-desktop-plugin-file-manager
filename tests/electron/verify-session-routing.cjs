const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const from = directory => directory ? createRequire(join(directory, 'package.json')) : require;
const { _electron } = from(process.env.PDF_PLAYWRIGHT_DIR)('playwright');
const electron = from(process.env.PDF_ELECTRON_DIR)('electron');

async function verify() {
  const temp = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'pifm-routing-'));
  const primary = join(temp, 'primary');
  const secondary = join(temp, 'second-folder');
  const scratch = join(temp, 'scratch');
  let app;
  try {
    for (const [path, name] of [[primary, 'primary'], [secondary, 'secondary'], [scratch, 'session']]) {
      await fs.mkdir(path);
      await fs.writeFile(join(path, 'example.txt'), `${name} contents`);
      await fs.writeFile(join(path, `${name}.txt`), name);
    }
    app = await _electron.launch({ executablePath: electron, args: [join(__dirname, 'main.cjs')], env: {
      ...process.env, FM_WORKBENCH_TEST: '1', PDF_FIXTURE_DIR: primary, PDF_PROFILE_DIR: join(temp, 'profile'),
      FM_SECOND_ROOT: secondary, PDF_PLUGIN_DIR: process.env.PDF_PLUGIN_DIR || resolve(__dirname, '../..'),
    } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    const row = name => page.locator(`[role=treeitem][data-path="${name}"]`);
    const header = page.locator('button.fm-rootchip');
    const show = path => app.evaluate(({ BrowserWindow }, value) =>
      BrowserWindow.getAllWindows()[0].webContents.send('test:view:open', { path: value }), path);
    await row('primary.txt').waitFor();
    await app.evaluate(({ BrowserWindow }, directory) => {
      global.pi.session = { getActiveDirectory: async () => directory };
      BrowserWindow.getAllWindows()[0].webContents.send('test:session:activated', directory);
    }, { sessionId: 'fixture', path: scratch, projectPath: primary });
    const interruptSelection = async () => {
      await header.click();
      await page.getByRole('menuitem', { name: 'Session folder' }).waitFor();
      const gate = await app.evaluate(() => global.loadingGate.hold('fm.prefs.set'));
      await page.getByRole('menuitem', { name: 'second-folder' }).click();
      const deadline = Date.now() + 8000;
      while (!await app.evaluate((_, key) => global.loadingGate.entered(key), gate)) {
        assert.ok(Date.now() < deadline, 'root preference was not written');
      }
      await show(join(scratch, 'example.txt'));
      await page.locator('.cm-content').filter({ hasText: 'session contents' }).waitFor();
      await app.evaluate((_, key) => global.loadingGate.release(key), gate);
    };
    await interruptSelection();
    await show('example.txt');
    await header.filter({ hasText: 'Workbench fixture' }).waitFor();
    await page.locator('.cm-content').filter({ hasText: /primary contents|secondary contents/ }).waitFor();
    assert.equal(await page.locator('.cm-content').innerText(), 'primary contents');
    await row('primary.txt').waitFor();
    assert.equal(await row('secondary.txt').count(), 0);
    await interruptSelection();
    await app.evaluate(({ BrowserWindow }) => {
      global.pi.session.getActiveDirectory = async () => null;
      BrowserWindow.getAllWindows()[0].webContents.send('test:session:activated', null);
    });
    await header.filter({ hasText: 'Workbench fixture' }).waitFor();
    await row('primary.txt').waitFor();
    await row('example.txt').dblclick();
    await page.locator('.cm-content').filter({ hasText: 'primary contents' }).waitFor();
    console.log('PASS superseded root switch: heading, listing and same-name document agree.');
  } finally {
    try { await app?.close(); } finally { await fs.rm(temp, { recursive: true, force: true }); }
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
