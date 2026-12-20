const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');

const from = dir => dir ? createRequire(path.join(dir, 'package.json')) : require;
const { _electron } = from(process.env.PDF_PLAYWRIGHT_DIR)('playwright');
const executablePath = from(process.env.PDF_ELECTRON_DIR)('electron');
const root = path.resolve(process.env.PI_DESKTOP_DIR);
const helper = name => import(pathToFileURL(path.join(root, 'scripts/e2e', name + '.mjs')).href);
const evidence = process.env.PDF_EVIDENCE_DIR;
const baseline = process.argv.includes('--baseline');
const bundled = process.argv.includes('--bundled');

async function openManager(app, shell) {
  const launcher = shell.locator('.work-panel-launcher').getByRole('button', { name: /^(File Manager|文件管理器)$/ });
  await launcher.click();
  const manager = /pi\.file-manager\/.*views\//;
  const match = async page => {
    await page.waitForURL(manager, { timeout: 18000 });
    return page;
  };
  return Promise.any([
    app.waitForEvent('window', { timeout: 18000, predicate: match }),
    ...app.windows().map(match),
  ]);
}

async function seed(env, project) {
  const { Host } = await helper('host');
  const { beginTurn, endTurn, createSession, configureSession } = await helper('session');
  const host = new Host(env.PI_DESKTOP_HOST_BIN, env.PI_DESKTOP_DATA_DIR, { quiet: true, env });
  await host.start();
  try {
    await host.call('settings.set', { locale: 'zh-CN' });
    if (!bundled) await host.call('plugins.installFromPackage', {
      path: path.resolve(process.env.FM_PACKAGE), enable: true,
      grantedPermissions: ['ui.view', 'fs.read', 'ui.contextCards', 'shell.openExternal',
        ...baseline ? [] : ['session.artifacts.read', 'session.artifacts.preview']],
    });
    const { effective: shell } = await host.call('commandShells.list');
    const make = async (title, directory = project) => {
      const session = await createSession(host, directory, title);
      await configureSession(host, session, 'agent', 'auto');
      return session.id;
    };
    const first = await make('门店销售日报');
    const other = await make('库存盘点');
    const loose = await make('临时报表', null);
    const turn = async (sessionId, content, actions) => {
      const turnId = await beginTurn(host, sessionId);
      await host.call('session.appendMessage', { sessionId, turnId,
        message: { id: randomUUID(), role: 'user', content, createdAt: new Date().toISOString() } });
      for (const [toolName, args] of actions) {
        const response = await host.call('tools.execute', { sessionId, turnId, toolCallId: randomUUID(), toolName,
          args, mode: 'agent', expectedCommandShellId: shell.id, expectedCommandShellDialect: shell.dialect });
        assert.equal(response.ok, true, JSON.stringify(response.content));
        if (toolName === 'Bash') assert.equal(response.content.exitCode, 0, JSON.stringify(response.content));
      }
      await endTurn(host, turnId);
    };
    const generate = (content, binary = false) => ['Bash', { command: `"${process.execPath}" -e 'const fs = require("fs"), output = process.env.PI_OUTPUT_DIR; fs.writeFileSync(output + "/daily.csv", ${JSON.stringify(content)}); ${binary ? 'fs.writeFileSync(output + "/data.bin", Buffer.from([0,255,2]))' : ''}'` }];
    const csv = '门店,订单量,销售额（元）\n东区,126,18420\n西区,98,13600\n';
    const updated = csv.replace('98,13600', '105,14350') + '南区,83,12060\n';
    await turn(first, '整理门店订单，生成销售日报和汇总说明。', [
      ['Write', { path: 'summary.md', content: '# 门店销售日报\n\n按门店汇总订单量和销售额。\n' }], generate(csv, true),
    ]);
    await turn(first, '核对统计口径，暂不改动文件。', []);
    await turn(first, '更正西区数据，补上南区，再生成一次日报。', [generate(updated)]);
    await turn(other, '生成库存报表。', [generate('商品,库存\n咖啡,418\n')]);
    await turn(loose, '不要创建项目，直接导出临时报表。', [generate('日期,临时统计\n12-20,320\n')]);
    return { first, other, loose, updated };
  } finally { await host.stop(); }
}

async function verify() {
  const { resolveHostBinary } = await helper('host');
  const temp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'fm-artifacts-'));
  const project = path.join(temp, 'sales');
  const home = path.join(temp, 'home');
  let app;
  try {
    await fs.mkdir(project);
    await fs.mkdir(home);
    if (evidence) await fs.mkdir(evidence, { recursive: true });
    const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'),
      PI_DESKTOP_AGENTS_DIR: path.join(temp, 'agents'), PI_CODING_AGENT_DIR: path.join(temp, 'agent'),
      PI_DESKTOP_DATA_DIR: path.join(temp, 'data'), PI_DESKTOP_HOST_BIN: resolveHostBinary(), ELECTRON_RENDERER_URL: '' };
    const { first, other, loose, updated } = await seed(env, project);
    const desktop = path.join(root, 'apps/desktop');
    const cwd = baseline ? path.join(temp, 'apps/desktop') : desktop;
    if (baseline) {
      await fs.mkdir(cwd, { recursive: true });
      await fs.symlink(path.join(root, 'packages'), path.join(temp, 'packages'), 'junction');
      await fs.cp(path.join(desktop, 'out'), path.join(cwd, 'out'), { recursive: true });
      await fs.copyFile(path.join(desktop, 'package.json'), path.join(cwd, 'package.json'));
      await fs.symlink(path.join(desktop, 'node_modules'), path.join(cwd, 'node_modules'), 'junction');
      await fs.cp(path.join(desktop, 'resources'), path.join(cwd, 'resources'), {
        recursive: true, filter: source => path.basename(source) !== 'pi.file-manager',
      });
      if (bundled) await fs.cp(path.resolve(process.env.PDF_PLUGIN_DIR), path.join(cwd, 'resources/plugins/pi.file-manager'), { recursive: true });
    }
    app = await _electron.launch({ executablePath, cwd,
      args: [`--user-data-dir=${path.join(temp, 'profile')}`, '.'], env });
    const ready = page => page.waitForFunction(() => !!window.__PI_DESKTOP__?.selectSession, null, { timeout: 20000 }).then(() => page);
    const shell = await Promise.any([...app.windows().map(ready), app.waitForEvent('window', { timeout: 25000, predicate: ready })]);
    shell.setDefaultTimeout(15000);
    await shell.evaluate(() => window.__PI_DESKTOP__.skipStartupOverlays());
    await shell.locator('.app-shell:not(.app-shell-boot):not(.is-booting)').waitFor();
    const select = async id => {
      await shell.evaluate(session => window.__PI_DESKTOP__.selectSession(session), id);
      await shell.locator(`[data-sidebar-session-row="${id}"] [aria-current="page"]`).first().waitFor();
    };
    await select(first);
    await shell.getByRole('button', { name: /^(Toggle side panel|切换侧边面板)/ }).first().click();
    const page = await openManager(app, shell);
    page.setDefaultTimeout(10000);
    assert.ok(page.url().includes(bundled ? 'resources/plugins/' : 'plugins/installed/'));
    const shot = async name => { if (evidence) await page.screenshot({ path: path.join(evidence, name + '.png') }); };
    await page.locator('[data-path="summary.md"]').first().waitFor();
    const maximize = async () => {
      await shell.locator('.work-panel-maximize[aria-pressed="false"]').click();
      await page.waitForFunction(() => window.innerWidth > 540);
    };
    if (baseline) {
      await maximize();
      assert.equal(await page.locator('[data-view="artifacts"]').count(), 0);
      await shot('before');
      console.log('Session artifacts: previous File Manager view captured.');
      return;
    }
    const enter = async () => {
      if (!await page.locator('#fm-artifacts').count()) await page.locator('[data-view="artifacts"]').click();
    };
    await enter();
    const text = value => page.locator('.art-preview').getByText(value).waitFor();
    await text(/南区,83,12060/);
    await page.waitForFunction(() => window.innerWidth > 150 && window.innerWidth <= 390);
    await shot('compact');
    await maximize();
    await shot('files');
    await app.evaluate(({ shell: system }) => {
      system.showItemInFolder = target => { globalThis.revealedArtifact = target; };
    });
    await page.getByRole('button', { name: /定位原文件|Reveal original/ }).click();
    await page.getByRole('button', { name: /定位原文件|Reveal original/, disabled: false }).waitFor();
    const original = await app.evaluate(() => globalThis.revealedArtifact);
    assert.ok(original.startsWith(path.join(env.PI_DESKTOP_DATA_DIR, 'session-artifacts', first, 'outputs') + path.sep));
    assert.equal(await fs.readFile(original, 'utf8'), updated);
    await fs.unlink(original);
    await page.getByRole('button', { name: /定位原文件|Reveal original/ }).click();
    await page.locator('.art-notice').filter({ hasText: /原文件已不存在|original file is no longer available/ }).waitFor();
    await shot('missing-original');
    await page.locator('.art-detail select').selectOption({ index: 1 });
    await text(/98,13600/);
    await page.locator('.art-detail select').selectOption({ index: 0 });
    await text(/南区,83,12060/);
    await page.getByRole('button', { name: /上一版|Compare/ }).click();
    await page.locator('[data-change="remove"]').getByText(/98,13600/).waitFor();
    await shot('compare');
    await page.getByRole('button', { name: /按轮次|Turns/ }).click();
    await page.getByRole('spinbutton').fill('2');
    await text(/南区,83,12060/);
    assert.equal(await page.locator('.art-row').count(), 1);
    await shot('recent');
    await page.getByRole('spinbutton').fill('');
    await page.locator('.art-row').filter({ hasText: 'data.bin' }).click();
    await text(/二进制|Binary/);
    await shot('turns');
    await page.locator('.art-row').filter({ hasText: 'daily.csv' }).first().click();
    await text(/南区,83,12060/);
    const copy = path.join(temp, 'export.csv');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, copy);
    await page.getByRole('button', { name: /另存为|Save as/ }).click();
    await page.locator('.art-notice').filter({ hasText: /已保存副本|Copy saved/ }).waitFor();
    assert.equal(await fs.readFile(copy, 'utf8'), updated);
    await page.locator('.art-detail select').selectOption({ index: 1 });
    await text(/98,13600/);
    await select(other);
    await text(/咖啡,418/);
    assert.equal(await page.locator('#fm-artifacts').getByText(/南区|summary.md/).count(), 0);
    await shot('other-session');
    await select(first);
    await text(/南区,83,12060/);
    const resize = shell.locator('.work-panel-maximize');
    if (await resize.getAttribute('aria-pressed') === 'true') await resize.click();
    await shell.locator('.app-shell:not(.work-panel-maximized)').waitFor();
    await select(loose);
    await shell.getByRole('button', { name: /^(Toggle side panel|切换侧边面板)/ }).first().click();
    const launcher = shell.locator('.work-panel-launcher').getByRole('button', { name: /^(File Manager|文件管理器)$/ });
    if (await launcher.isVisible()) await launcher.click();
    await page.waitForFunction(() => window.innerWidth > 150);
    if (await page.locator('.art-open').isVisible()) await page.locator('.art-open').click();
    await text(/临时统计/);
    await shot('no-project');
    console.log(`Session artifacts: ${bundled ? 'bundled' : 'installed'} view, snapshots, diff, real turns, binary, reveal, export and isolation passed.`);
  } catch (error) {
    if (app && evidence) await Promise.all(app.windows().map((page, index) => page.screenshot({ path: path.join(evidence, `debug-${index}.png`), timeout: 2500 }).catch(() => null)));
    throw error;
  } finally {
    const fallback = setTimeout(() => app?.process().kill('SIGKILL'), 5000);
    try { await app?.close(); } finally { clearTimeout(fallback); await fs.rm(temp, { recursive: true, force: true }); }
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
