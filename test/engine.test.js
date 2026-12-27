const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { Engine, cleanSettings, mergeProperties, readLine } = require('../lib/engine');
const make = (mode, opts) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dost-')); return new Engine(d, opts || { launch: { cmd: process.execPath, args: [path.join(__dirname, 'fake-server.js'), mode || ''] } }); };
const until = (e, f) => new Promise((r) => { const c = () => { if (f(e)) { e.off('change', c); r(); } }; e.on('change', c); c(); });

test('settings are kept safe', () => {
  const s = cleanSettings({ world: '../../evil', ram: 9999, port: 1, difficulty: 'x', friends: ['ok_1', 'a b', 'x\nstop'] });
  assert.equal(s.world, 'evil'); assert.equal(s.port, 1024); assert.equal(s.difficulty, 'normal'); assert.deepEqual(s.friends, ['ok_1']);
  assert.equal(cleanSettings({ world: '///' }).world, 'world'); assert.equal(cleanSettings({ world: 'logs' }).world, 'world');
});
test('properties keep unknown keys', () => {
  assert.equal(mergeProperties('#hi\nmotd=Yo\nmax-players=20\n', { 'max-players': 5, difficulty: 'easy' }), '#hi\nmotd=Yo\nmax-players=5\ndifficulty=easy\n');
});
test('properties handle spaces and repeats', () => {
  assert.equal(mergeProperties(' max-players = 9\nmotd=a = b\nmax-players=3\n', { 'max-players': 5 }), 'max-players=5\nmotd=a = b\n');
  assert.equal(mergeProperties('', { a: 1 }), 'a=1\n');
});
test('chat cannot fake events', () => {
  assert.equal(readLine('[1] [Server thread/INFO]: <Bob> FAILED TO BIND TO PORT'), null);
  assert.equal(readLine('[1] [Server thread/INFO]: <Bob> Eve joined the game'), null);
});
test('needs EULA first', async () => { const e = make(); await e.start(); assert.equal(e.state, 'off'); assert.equal(e.problem.key, 'errEula'); assert.ok(!fs.existsSync(path.join(e.serverDir, 'eula.txt'))); });
test('start, join, live backup, leave, stop', async () => {
  const e = make(); e.settings.eulaAccepted = true; e.saveSettings({ friendsOnly: true, friends: ['Dost_1'] });
  await e.start(); await until(e, (x) => x.state === 'on');
  e.send('join'); await until(e, (x) => x.players.size === 1); assert.deepEqual([...e.players], ['Dost_1']);
  const zip = await e.backup(); const list = execFileSync('/usr/bin/unzip', ['-l', zip]).toString();
  assert.match(list, /level\.dat/); assert.doesNotMatch(list, /session\.lock/);
  e.send('leave'); await until(e, (x) => x.players.size === 0);
  await e.stop(); assert.equal(e.state, 'off'); assert.equal(e.problem, null);
  assert.equal(fs.readFileSync(path.join(e.serverDir, 'commands.txt'), 'utf8'), 'whitelist reload\nwhitelist add Dost_1\njoin\nsave-off\nsave-all flush\nsave-on\nleave\nstop\n');
  await e.start(); await until(e, (x) => x.state === 'on'); await e.stop();
});
test('port problem is explained', async () => { const e = make('port'); e.settings.eulaAccepted = true; await e.start(); await until(e, (x) => x.state === 'off'); assert.equal(e.problem.key, 'errPort'); });
test('crash is reported', async () => { const e = make(); e.settings.eulaAccepted = true; await e.start(); await until(e, (x) => x.state === 'on'); e.send('crash'); await until(e, (x) => x.state === 'off'); assert.deepEqual(e.problem, { key: 'errCrash', args: { code: 3 } }); });
test('offline gives a friendly message', async () => { const e = make('', { fetchImpl: async () => { throw new Error('x'); } }); e.settings.eulaAccepted = true; await e.start(); assert.equal(e.state, 'off'); assert.equal(e.problem.key, 'errInternet'); });
test('older version cannot open newer world', async () => {
  const list = { versions: [{ id: '2', type: 'release', url: 'u', releaseTime: '2026-02-01' }, { id: '1', type: 'release', url: 'u', releaseTime: '2026-01-01' }] };
  const e = make('', { fetchImpl: async () => ({ ok: true, json: async () => list }) }); e.settings.eulaAccepted = true; e.settings.worldVersions = { world: { id: '2', releaseTime: '2026-02-01' } }; e.settings.version = '1';
  await e.start(); assert.deepEqual(e.problem, { key: 'errOldVersion', args: { world: 'world', version: '2' } });
});

test('own server file is listed and its version is read', async () => {
  const e = make('', { fetchImpl: async () => { throw new Error('offline'); } });
  await e.localFiles();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jar-'));
  fs.writeFileSync(path.join(tmp, 'version.json'), JSON.stringify({ id: '9.9', build_time: '2026-01-01T00:00:00Z', java_version: 21 }));
  execFileSync('/usr/bin/zip', ['-qj', path.join(e.filesDir, 'my server.jar'), path.join(tmp, 'version.json')]);
  fs.writeFileSync(path.join(e.filesDir, 'plain.jar'), 'not a zip'); fs.writeFileSync(path.join(e.filesDir, 'notes.txt'), '');
  assert.deepEqual(await e.localFiles(), ['my server.jar', 'plain.jar']);
  e.saveSettings({ version: 'file:my server.jar' });
  const r = await e.prepareServer(); assert.equal(r.java, 21); assert.equal(r.version.id, '9.9');
  e.settings.worldVersions = { world: { id: '10', releaseTime: '2026-05-01' } }; await assert.rejects(e.prepareServer(), { key: 'errOldVersion' });
  e.settings.worldVersions = { world: { id: '9.9', releaseTime: '2026-05-01' } }; await e.prepareServer();
  e.saveSettings({ version: 'file:plain.jar' }); assert.equal((await e.prepareServer()).java, 25);
  e.saveSettings({ version: 'file:gone.jar' }); await assert.rejects(e.prepareServer(), { key: 'errFileGone' });
  assert.equal(cleanSettings({ version: 'file:../../x.jar' }).version, '');
  assert.equal(readLine('no main manifest attribute, in x.jar').key, 'errNotServer');
});

test('Paper style console lines are understood', () => {
  assert.equal(readLine('[12:00:00 INFO]: Done (9.1s)! For help, type "help"').type, 'ready');
  assert.deepEqual(readLine('\x1b[33m[12:00:00 INFO]: Dost_1 joined the game\x1b[m'), { type: 'join', name: 'Dost_1' });
  assert.equal(readLine('[12:00:00 INFO]: <Bob> Eve joined the game'), null);
});
const crypto = require('crypto');
const reply = (body) => (Buffer.isBuffer(body) ? new Response(body) : Response.json(body));
function fakeWeb(e, log = []) {
  const bytes = Buffer.from('jar'); const sha = (a) => crypto.createHash(a).update(bytes).digest('hex');
  const plug = (name, needs) => [{ version_type: 'release', dependencies: needs.map((p) => ({ dependency_type: 'required', project_id: p })), files: [{ primary: true, url: 'https://cdn.modrinth.com/' + name, filename: '../' + name, hashes: { sha512: sha('sha512') } }] }];
  return async (url) => {
    log.push(url); const u = decodeURIComponent(url);
    if (/version_manifest/.test(u)) return reply({ versions: ['3', '2', '1'].map((id) => ({ id, type: 'release', url: 'meta', releaseTime: '2026-0' + id + '-01' })) });
    if (u === 'meta') return reply({ javaVersion: { majorVersion: 25 }, downloads: { server: {} } });
    if (/projects\/paper$/.test(u)) return reply({ versions: { a: ['2', '2-rc-1', '1'] } });
    if (/versions\/2\/builds/.test(u)) return reply([{ id: 7, channel: 'BETA', downloads: { 'server:default': { url: 'paperjar', checksums: { sha256: sha('sha256') } } } }]);
    if (u === 'paperjar' || /cdn\.modrinth/.test(u)) return reply(bytes);
    if (/project\/A\/version/.test(u)) return reply(plug('a.jar', ['B'])); if (/project\/B\/version/.test(u)) return reply(plug('b.jar', ['A']));
    if (/project\/C\/version/.test(u)) return reply([]);
    const m = /project\/(\w)$/.exec(u); if (m) return reply({ title: 'Plugin ' + m[1] });
    throw new Error('unexpected ' + u);
  };
}
test('Paper picks a version it supports, and reuses its download', async () => {
  const log = []; const e = make('', { fetchImpl: fakeWeb(null, log) }); e.saveSettings({ type: 'paper' });
  const r = await e.prepareServer(); assert.equal(r.version.id, '2'); assert.equal(r.beta, true); assert.match(r.jar, /paper-2-7\.jar$/);
  await e.prepareServer(); assert.equal(log.filter((u) => u === 'paperjar').length, 1);
});
test('plugins install with what they need, and stay inside the folder', async () => {
  const e = make('', { fetchImpl: fakeWeb() }); e.saveSettings({ type: 'paper' });
  assert.deepEqual(await e.installPlugin('A'), ['Plugin A', 'Plugin B']);
  assert.deepEqual((await e.pluginList()).map((p) => [p.id, p.title]).sort(), [['A', 'Plugin A'], ['B', 'Plugin B']]);
  assert.equal(fs.readdirSync(e.serverDir).join(), 'plugins');
  await e.installPlugin('A'); assert.equal((await e.pluginList()).length, 2);
  await assert.rejects(e.installPlugin('C'), { key: 'errPluginNone' }); assert.equal(e.busy, false); assert.equal(e.step, null);
  await assert.rejects(e.pluginPath('../server.properties'), { key: 'errPluginGone' });
});

test('editing server.properties keeps the screen and the file in agreement', async () => {
  const e = make(); assert.match(await e.readConfig(), /max-players=5/);
  const s = await e.saveConfig('motd=Hello\r\nmax-players = 12\npvp=false\nlevel-name=../bad\nwhite-list=true\nserver-port=99999\nonline-mode=false\n');
  assert.equal(s.maxPlayers, 12); assert.equal(s.friendsOnly, true); assert.equal(s.world, 'bad'); assert.equal(s.port, 65535);
  const f = await e.readConfig(); for (const l of ['motd=Hello', 'pvp=false', 'level-name=bad', 'server-port=65535', 'online-mode=false']) assert.ok(f.split('\n').includes(l), l);
  assert.equal(f.match(/max-players/g).length, 1);
  e.state = 'on'; await assert.rejects(e.saveConfig('x=1'), { key: 'errConfigBusy' });
});

test('the account check is on unless it is clearly turned off', async () => {
  const e = make(); assert.match(await e.readConfig(), /^online-mode=true$/m);
  e.saveSettings({ accountCheck: false }); assert.match(await e.readConfig(), /^online-mode=false$/m);
  for (const [line, on] of [['online-mode=true', true], ['online-mode: false', false], ['online-mode=oops', true], ['online-mode = FALSE', false]]) {
    assert.equal((await e.saveConfig(line + '\n')).accountCheck, on, line);
    const f = await e.readConfig(); assert.deepEqual(f.match(/online-mode.*/g), [`online-mode=${on}`], line);
  }
});

test('operators and rules are sent only when they change', async () => {
  const e = make(); e.settings.eulaAccepted = true;
  const run = async (input) => { fs.rmSync(path.join(e.serverDir, 'commands.txt'), { force: true }); e.saveSettings(input); await e.start(); await until(e, (x) => x.state === 'on'); await e.stop(); return fs.readFileSync(path.join(e.serverDir, 'commands.txt'), 'utf8').trim().split('\n').slice(1, -1); };
  assert.deepEqual(await run({}), []);
  const first = await run({ operators: ['Dost_1', 'bad name', 'x\nstop'], pvp: false, keepItems: true });
  assert.equal(first[0], 'op Dost_1'); assert.equal(first.filter((l) => /^op /.test(l)).length, 1);
  for (const l of ['execute in minecraft:the_nether run gamerule pvp false', 'execute in minecraft:overworld run gamerule keep_inventory true']) assert.ok(first.includes(l), l);
  assert.match(await e.readConfig(), /^op-permission-level=3$/m); assert.match(await e.readConfig(), /^pvp=false$/m);
  assert.deepEqual(await run({}), ['op Dost_1']);
  assert.deepEqual(await run({ opPower: 4 }), ['deop Dost_1', 'op Dost_1']);
  assert.deepEqual(await run({ operators: [] }), ['deop Dost_1']);
  assert.equal((await run({ world: 'second' })).length, 9); // a new world starts from the game's own rules
  assert.equal(cleanSettings({ opPower: 99 }).opPower, 4);
});

test('every message exists in both languages', () => {
  const { T, translate } = require('../ui/strings');
  const holes = (t) => [...new Set(t.match(/\{\w+\}/g) || [])].sort();
  for (const [k, v] of Object.entries(T)) { assert.equal(v.length, 2, k); assert.ok(v[0] && v[1], k); assert.deepEqual(holes(v[0]), holes(v[1]), k); }
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const used = [...read('lib/engine.js').matchAll(/'((?:err|step)[A-Z]\w*)'/g), ...read('ui/index.html').matchAll(/data-t(?:-hint|-label)?="(\w+)"/g), ...(read('ui/ui.js') + read('main.js')).matchAll(/\bt\('(\w+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 60); for (const k of used) assert.ok(T[k], 'missing text: ' + k);
  assert.equal(translate('en', 'errCrash', { code: 3 }).includes('code 3'), true); assert.equal(translate('xx', 'off'), 'Stopped');
  assert.equal(cleanSettings({}).language, 'en'); assert.equal(cleanSettings({ language: 'fr' }).language, 'en');
});
