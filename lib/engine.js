// Everything the app does for the player: find downloads, prepare files, run the server.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const sources = require('./sources');

const AGENT = { 'User-Agent': 'DostServer/0.1.0' };
const WEEK = 7 * 24 * 3600 * 1000;
const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const WIN = process.platform === 'win32';
const TOTAL_GB = Math.floor(os.totalmem() / 1024 ** 3);
const MAX_RAM = Math.max(1, TOTAL_GB - 2);

const DEFAULTS = {
  type: 'vanilla', version: '', ram: Math.min(4, Math.max(1, Math.floor(TOTAL_GB / 4))), maxPlayers: 5,
  difficulty: 'normal', gamemode: 'survival', world: 'world', port: 25565,
  friendsOnly: false, accountCheck: true, friends: [],
  operators: [], opPower: 3, pvp: true, keepItems: false, applied: { operators: [], opPower: 0, worlds: {} }, inviteAddress: '', eulaAccepted: false, language: 'en', worldVersions: {},
};

// Carries a message key from ui/strings.js, so the screen can show it in the chosen language.
class AppError extends Error {
  constructor(key, args = {}) { super(key); this.key = key; this.args = args; }
}
const describe = (e) => (e instanceof AppError ? { key: e.key, args: e.args } : { key: 'errUnknown', args: { message: e.message } });

const playerNames = (list) => [...new Set(list.map(String).filter((n) => /^\w{3,16}$/.test(n)))].slice(0, 50);

function cleanSettings(input, base = DEFAULTS) {
  const s = { ...DEFAULTS, ...base };
  const int = (v, lo, hi, old) => (Number.isFinite(+v) && v !== '' ? Math.min(hi, Math.max(lo, Math.round(+v))) : old);
  if (['vanilla', 'paper', 'purpur'].includes(input.type)) s.type = input.type;
  if ('ram' in input) s.ram = int(input.ram, 1, MAX_RAM, s.ram);
  if ('maxPlayers' in input) s.maxPlayers = int(input.maxPlayers, 1, 50, s.maxPlayers);
  if ('port' in input) s.port = int(input.port, 1024, 65535, s.port);
  if (['peaceful', 'easy', 'normal', 'hard'].includes(input.difficulty)) s.difficulty = input.difficulty;
  if (['survival', 'creative', 'adventure'].includes(input.gamemode)) s.gamemode = input.gamemode;
  if (typeof input.version === 'string' && /^[\w.\- ]{0,40}$/.test(input.version)) s.version = input.version;
  // "file:name.jar" means a server file the player put in the server-files folder.
  if (typeof input.version === 'string' && /^file:[^/\\:\0\r\n]{1,120}\.jar$/i.test(input.version)) s.version = input.version;
  if (typeof input.world === 'string') {
    // The world name becomes a folder name, so only safe characters survive.
    const w = input.world.trim().replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 32);
    const reserved = /^(con|prn|aux|nul|com\d|lpt\d|logs|libraries|versions|config)$/i;
    if (w && !reserved.test(w)) s.world = w;
  }
  if (['en', 'hinglish'].includes(input.language)) s.language = input.language;
  if ('friendsOnly' in input) s.friendsOnly = !!input.friendsOnly;
  if ('accountCheck' in input) s.accountCheck = input.accountCheck !== false;
  if (Array.isArray(input.friends)) s.friends = playerNames(input.friends);
  if (Array.isArray(input.operators)) s.operators = playerNames(input.operators);
  if ('opPower' in input) s.opPower = int(input.opPower, 2, 4, s.opPower);
  if ('pvp' in input) s.pvp = !!input.pvp;
  if ('keepItems' in input) s.keepItems = !!input.keepItems;
  if (typeof input.inviteAddress === 'string') s.inviteAddress = input.inviteAddress.trim().replace(/[^A-Za-z0-9.:-]/g, '').slice(0, 120);
  return s;
}

// Change only the keys we manage, and keep everything else the player or server wrote.
function mergeProperties(text, values) {
  const left = { ...values };
  const lines = [];
  for (const line of text.replace(/\n$/, '').split(/\r?\n/)) {
    const m = /^\s*([^#!=:\s][^=:]*?)\s*[=:]/.exec(line);
    if (!m || !(m[1] in values)) { if (line || lines.length) lines.push(line); continue; }
    if (!(m[1] in left)) continue; // the same key written twice
    lines.push(`${m[1]}=${left[m[1]]}`);
    delete left[m[1]];
  }
  for (const [k, v] of Object.entries(left)) lines.push(`${k}=${v}`);
  return lines.join('\n') + '\n';
}

// Reads one line of server output. Names are matched only in real server messages, not in chat.
function readLine(raw) {
  const line = raw.replace(/\x1b\[[\d;]*m/g, '');
  // Official: "[12:00:00] [Server thread/INFO]: text". Paper and Purpur: "[12:00:00 INFO]: text".
  const m = /^(?:\[[^\]]+\] \[[^\]]+\/|\[[\d:]+ )(INFO|WARN|ERROR|FATAL)\]: (.*)$/.exec(line);
  const msg = m ? m[2] : line;
  let x;
  if (m && /^Done \([\d.,]+s\)!/.test(msg)) return { type: 'ready' };
  if (m && (x = /^(\w{3,16}) joined the game$/.exec(msg))) return { type: 'join', name: x[1] };
  if (m && (x = /^(\w{3,16}) left the game$/.exec(msg))) return { type: 'leave', name: x[1] };
  if (m && /^Saved the game/.test(msg)) return { type: 'saved' };
  if (m && /^<|^\[/.test(msg)) return null;
  if (/FAILED TO BIND TO PORT/.test(msg)) return { type: 'problem', key: 'errPort' };
  if (/OutOfMemoryError|Could not reserve enough space/.test(msg)) return { type: 'problem', key: 'errMemory' };
  if (/UnsupportedClassVersionError/.test(msg)) return { type: 'problem', key: 'errJavaVersion' };
  if (/no main manifest attribute|Invalid or corrupt jarfile/.test(msg)) return { type: 'problem', key: 'errNotServer' };
  if (/session\.lock|DirectoryLock/.test(msg)) return { type: 'problem', key: 'errWorldOpen' };
  return null;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.stdout.resume();
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(err.slice(-400) || `exit ${c}`))));
  });
}
const TAR = WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
const exists = (p) => fsp.access(p).then(() => true, () => false);

// Reads one small text file out of a jar (a jar is a zip).
function readFromJar(jar, name) {
  return new Promise((resolve) => {
    const p = spawn(TAR, ['-xOf', jar, name], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.resume();
    p.on('error', () => resolve(''));
    p.on('close', () => resolve(out));
  });
}

class Engine extends EventEmitter {
  // `launch` lets tests swap the real server for a fake one.
  constructor(dir, { launch, fetchImpl } = {}) {
    super();
    this.dir = dir;
    this.launch = launch;
    this.fetch = fetchImpl || fetch;
    this.state = 'off'; // off | preparing | starting | on | stopping
    this.players = new Set();
    this.step = null;
    this.problem = null;
    this.notice = null;
    this.busy = false; // true while a plugin is being installed
    this.log = [];
    this.proc = null;
    fs.mkdirSync(dir, { recursive: true });
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file('settings.json'), 'utf8')); } catch {}
    this.settings = { ...DEFAULTS, ...saved };
  }

  file(...p) { return path.join(this.dir, ...p); }
  get serverDir() { return this.file('server'); }
  get pluginsDir() { return path.join(this.serverDir, 'plugins'); }
  get filesDir() { return this.file('server-files'); }

  snapshot() {
    return {
      state: this.state, step: this.step, problem: this.problem, notice: this.notice, busy: this.busy, players: [...this.players],
      settings: this.settings, maxRam: MAX_RAM, lan: this.lanAddress(), dir: this.dir,
    };
  }
  changed() { this.emit('change', this.snapshot()); }
  set(state, extra = {}) { this.state = state; Object.assign(this, extra); this.changed(); }
  progress(key, args = {}, percent = null) { this.step = { key, args, percent }; this.changed(); }

  lanAddress() {
    const all = Object.entries(os.networkInterfaces())
      .filter(([n]) => !/^(utun|bridge|vmnet|docker|veth|awdl|llw)|vEthernet|VirtualBox|VMware/i.test(n))
      .flatMap(([, a]) => a || []).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
    const ip = (all.find((a) => a.address.startsWith('192.168.')) || all[0] || {}).address;
    if (!ip) return '';
    return this.settings.port === 25565 ? ip : `${ip}:${this.settings.port}`;
  }

  writeSettings() {
    const f = this.file('settings.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(this.settings, null, 2));
    fs.renameSync(f + '.tmp', f);
  }
  saveSettings(input) {
    this.settings = cleanSettings(input, this.settings);
    this.writeSettings();
    this.changed();
    return this.settings;
  }
  acceptEula() { this.settings.eulaAccepted = true; this.writeSettings(); this.changed(); }

  // ---------- downloads ----------
  async json(url) {
    let r;
    try { r = await this.fetch(url, { headers: AGENT, signal: AbortSignal.timeout(20000) }); } catch { throw new AppError('errInternet'); }
    if (!r.ok) throw new AppError('errSite', { status: r.status });
    return r.json();
  }

  async download(url, dest, { hash, algo, label }) {
    const tmp = dest + '.part';
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    try {
      const r = await this.fetch(url, { headers: AGENT, signal: AbortSignal.timeout(20 * 60 * 1000) });
      if (!r.ok) throw new AppError('errSite', { status: r.status });
      const total = +r.headers.get('content-length') || 0;
      const h = crypto.createHash(algo);
      let got = 0, last = -1;
      const meter = new Transform({ transform: (chunk, _e, cb) => {
        h.update(chunk); got += chunk.length;
        const pc = total ? Math.floor((got / total) * 100) : null;
        if (pc !== last) { last = pc; this.progress(...label, pc); }
        cb(null, chunk);
      } });
      await pipeline(Readable.fromWeb(r.body), meter, fs.createWriteStream(tmp));
      if (h.digest('hex') !== hash) throw new AppError('errCorrupt');
      await fsp.rename(tmp, dest);
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      if (e instanceof AppError) throw e;
      if (e.code === 'ENOSPC') throw new AppError('errDisk');
      throw new AppError('errInterrupted');
    }
  }

  // Minecraft versions this kind of server supports, newest first.
  async versions(type = this.settings.type) {
    if (type !== 'vanilla') {
      const cache = this.file(`versions-${type}.json`);
      const all = await this.versions('vanilla');
      let ids;
      try {
        ids = await sources.servers[type].versions((u) => this.json(u));
        await fsp.writeFile(cache, JSON.stringify(ids));
      } catch (e) {
        try { ids = JSON.parse(await fsp.readFile(cache, 'utf8')); } catch { throw e; }
      }
      return all.filter((v) => ids.includes(v.id));
    }
    const cache = this.file('versions.json');
    try {
      const m = await this.json(MANIFEST);
      const list = m.versions.filter((v) => v.type === 'release').slice(0, 15).map(({ id, url, releaseTime }) => ({ id, url, releaseTime }));
      await fsp.writeFile(cache, JSON.stringify(list));
      return list;
    } catch (e) {
      try { return JSON.parse(await fsp.readFile(cache, 'utf8')); } catch { throw e; }
    }
  }

  async localFiles() {
    await fsp.mkdir(this.filesDir, { recursive: true });
    return (await fsp.readdir(this.filesDir)).filter((n) => /\.jar$/i.test(n) && !n.startsWith('.')).sort();
  }

  // Uses the player's own server file as it is. We only read its version, to choose Java and protect the world.
  async prepareLocalFile(name) {
    const jar = path.join(this.filesDir, name);
    if (!(await exists(jar))) throw new AppError('errFileGone', { name });
    let info = {};
    try { info = JSON.parse(await readFromJar(jar, 'version.json')); } catch { /* Some servers do not say; newest Java is the best guess. */ }
    const version = info.id && info.build_time ? { id: String(info.id), releaseTime: info.build_time } : null;
    if (version) this.protectWorld(version);
    return { jar, java: Number(info.java_version) || 25, version };
  }

  // Opening a world in an older version can destroy it, so refuse.
  protectWorld(v) {
    const before = this.settings.worldVersions[this.settings.world];
    if (before && before.id !== v.id && Date.parse(before.releaseTime) > Date.parse(v.releaseTime)) {
      throw new AppError('errOldVersion', { world: this.settings.world, version: before.id });
    }
  }

  async prepareServer() {
    if (this.settings.version.startsWith('file:')) return this.prepareLocalFile(this.settings.version.slice(5));
    const list = await this.versions();
    const v = this.settings.version ? list.find((x) => x.id === this.settings.version) : list[0];
    if (!v) throw new AppError('errNoVersion');
    this.protectWorld(v);
    const metaFile = this.file('jars', `${v.id}.json`);
    const jar = this.file('jars', `${v.id}.jar`);
    const { type } = this.settings;
    let meta;
    try { meta = JSON.parse(await fsp.readFile(metaFile, 'utf8')); } catch {
      const d = await this.json(v.url);
      if (!d.downloads || !d.downloads.server) throw new AppError('errNoServer');
      meta = { java: (d.javaVersion && d.javaVersion.majorVersion) || 8, server: d.downloads.server };
      await fsp.mkdir(path.dirname(metaFile), { recursive: true });
      await fsp.writeFile(metaFile, JSON.stringify(meta));
    }
    if (type !== 'vanilla') return { ...(await this.preparePluginServer(type, v.id)), java: meta.java, version: v };
    if (!(await exists(jar))) {
      await this.download(meta.server.url, jar, { hash: meta.server.sha1, algo: 'sha1', label: ['stepServer', { version: v.id }] });
    }
    return { jar, java: meta.java, version: v };
  }

  // Paper and Purpur publish new builds often, so look for an update at most once a week.
  async preparePluginServer(type, id) {
    const infoFile = this.file('jars', `${type}-${id}.json`);
    let have = null;
    try { have = JSON.parse(await fsp.readFile(infoFile, 'utf8')); } catch {}
    const jarOf = (b) => this.file('jars', `${type}-${id}-${b.build}.jar`);
    if (have && !(await exists(jarOf(have)))) have = null;
    if (have && Date.now() - have.checked < WEEK) return { jar: jarOf(have), beta: have.beta };
    try {
      const b = await sources.servers[type].build((u) => this.json(u), id);
      if (!have || have.build !== b.build) await this.download(b.url, jarOf(b), { hash: b.hash, algo: b.algo, label: ['stepType', { name: type === 'paper' ? 'Paper' : 'Purpur', version: id }] });
      await fsp.writeFile(infoFile, JSON.stringify({ build: b.build, beta: b.beta, checked: Date.now() }));
      if (have && have.build !== b.build) await fsp.rm(jarOf(have), { force: true });
      return { jar: jarOf(b), beta: b.beta };
    } catch (e) {
      if (have) return { jar: jarOf(have), beta: have.beta }; // no internet: the last one still works
      throw e;
    }
  }

  // ---------- plugins ----------
  async pluginNames() { try { return JSON.parse(await fsp.readFile(this.file('plugins.json'), 'utf8')); } catch { return {}; } }

  async pluginList() {
    const names = await this.pluginNames();
    const files = await fsp.readdir(this.pluginsDir).catch(() => []);
    return files.filter((f) => /\.jar$/i.test(f) && !f.startsWith('.')).sort().map((file) => ({ file, id: (names[file] || {}).id || '', title: (names[file] || {}).title || file }));
  }

  async gameVersion() {
    const { version } = this.settings;
    if (version.startsWith('file:')) {
      try { return JSON.parse(await readFromJar(path.join(this.filesDir, version.slice(5)), 'version.json')).id; } catch { throw new AppError('errPluginVersion'); }
    }
    if (version) return version;
    const [newest] = await this.versions();
    if (!newest) throw new AppError('errNoVersion');
    return newest.id;
  }

  async searchPlugins(query) {
    return sources.plugins.search((u) => this.json(u), String(query || '').slice(0, 80), await this.gameVersion());
  }

  // Installs a plugin and any other plugins it needs. Returns the titles that were added.
  async installPlugin(id) {
    if (this.state !== 'off' || this.busy) throw new AppError('errPluginBusy');
    this.busy = true;
    const added = [];
    try {
      const version = await this.gameVersion();
      const names = await this.pluginNames();
      const queue = [String(id)];
      const seen = new Set();
      while (queue.length && seen.size < 15) {
        const next = queue.shift();
        const wanted = seen.size === 0;
        if (seen.has(next)) continue;
        seen.add(next);
        const here = (await this.pluginList()).find((p) => p.id === next);
        if (here && !wanted) continue;
        const title = await sources.plugins.title((u) => this.json(u), next);
        const f = await sources.plugins.find((u) => this.json(u), next, version);
        if (!f) throw new AppError('errPluginNone', { name: title, version });
        const file = f.name.replace(/[^\w.+() -]/g, '_').replace(/^\.+/, '');
        if (!/\.jar$/i.test(file)) throw new AppError('errPluginNone', { name: title, version });
        await this.download(f.url, path.join(this.pluginsDir, file), { hash: f.hash, algo: 'sha512', label: ['stepPlugin', { name: title }] });
        if (here && here.file !== file) { await fsp.rm(path.join(this.pluginsDir, here.file), { force: true }); delete names[here.file]; }
        names[file] = { id: next, title };
        await fsp.writeFile(this.file('plugins.json'), JSON.stringify(names, null, 2));
        added.push(title);
        queue.push(...f.needs);
      }
      return added;
    } finally {
      this.busy = false;
      this.step = null;
      this.changed();
    }
  }

  // Full path of an installed plugin, or an error if the name is not one of ours to remove.
  async pluginPath(file) {
    if (this.state !== 'off' || this.busy) throw new AppError('errPluginBusy');
    if (!(await this.pluginList()).some((p) => p.file === file)) throw new AppError('errPluginGone');
    return path.join(this.pluginsDir, file);
  }

  async findJava(dir) {
    const name = WIN ? 'java.exe' : 'java';
    let kids;
    try { kids = await fsp.readdir(dir); } catch { return null; }
    for (const k of kids) for (const sub of ['bin', path.join('Contents', 'Home', 'bin')]) {
      const p = path.join(dir, k, sub, name);
      if (await exists(p)) return p;
    }
    return null;
  }

  async prepareJava(major) {
    const dir = this.file('java', String(major));
    const have = await this.findJava(dir);
    if (have) return have;
    this.progress('stepFindJava', { major });
    const osName = WIN ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
    let pkg;
    for (const arch of process.arch === 'arm64' ? ['aarch64', 'x64'] : ['x64']) {
      const a = await this.json(`https://api.adoptium.net/v3/assets/latest/${major}/hotspot?os=${osName}&architecture=${arch}&image_type=jre`);
      if (a[0]) { pkg = a[0].binary.package; break; }
    }
    if (!pkg) throw new AppError('errNoJava', { major });
    const file = this.file('java', path.basename(pkg.name));
    await this.download(pkg.link, file, { hash: pkg.checksum, algo: 'sha256', label: ['stepJava', { major }] });
    this.progress('stepUnpack');
    // Unpack beside the final folder, then rename, so a crash never leaves half a Java.
    const tmp = dir + '.tmp';
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { recursive: true });
    await run(TAR, ['-xf', file, '-C', tmp]);
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.rename(tmp, dir);
    await fsp.rm(file, { force: true });
    const java = await this.findJava(dir);
    if (!java) throw new AppError('errJavaUnpack');
    return java;
  }

  async writeConfig() {
    const s = this.settings;
    await fsp.mkdir(this.serverDir, { recursive: true });
    const f = path.join(this.serverDir, 'server.properties');
    const old = await fsp.readFile(f, 'utf8').catch(() => '');
    await fsp.writeFile(f, mergeProperties(old, {
      'max-players': s.maxPlayers, difficulty: s.difficulty, gamemode: s.gamemode, 'level-name': s.world,
      'server-port': s.port, 'white-list': s.friendsOnly, 'enforce-whitelist': s.friendsOnly, 'online-mode': s.accountCheck,
      'op-permission-level': s.opPower, pvp: s.pvp,
    }));
    if (s.eulaAccepted) await fsp.writeFile(path.join(this.serverDir, 'eula.txt'), 'eula=true\n');
  }

  // ---------- editing server.properties by hand ----------
  async readConfig() {
    await this.writeConfig(); // creates the file, and shows the settings chosen on screen
    return fsp.readFile(path.join(this.serverDir, 'server.properties'), 'utf8');
  }

  async saveConfig(text) {
    if (this.state !== 'off' || this.busy) throw new AppError('errConfigBusy');
    const clean = String(text).slice(0, 200000).replace(/\r\n?/g, '\n');
    const f = path.join(this.serverDir, 'server.properties');
    await fsp.mkdir(this.serverDir, { recursive: true });
    await fsp.writeFile(f + '.tmp', clean);
    await fsp.rename(f + '.tmp', f);
    // Copy values that also exist on screen back to the screen, so both always agree.
    const v = {};
    for (const line of clean.split('\n')) { const m = /^\s*([^#!=:\s][^=:]*?)\s*[=:]\s*(.*?)\s*$/.exec(line); if (m) v[m[1]] = m[2]; }
    const pick = { maxPlayers: 'max-players', difficulty: 'difficulty', gamemode: 'gamemode', world: 'level-name', port: 'server-port', opPower: 'op-permission-level' };
    const input = {};
    for (const [k, name] of Object.entries(pick)) if (name in v) input[k] = v[name];
    if ('white-list' in v) input.friendsOnly = v['white-list'] === 'true';
    if ('pvp' in v) input.pvp = v.pvp !== 'false';
    // Only a clear "false" turns the account check off.
    if ('online-mode' in v) input.accountCheck = v['online-mode'].toLowerCase() !== 'false';
    this.saveSettings(input);
    await this.writeConfig();
    return this.settings;
  }

  // ---------- running ----------
  async start() {
    if (this.state !== 'off' || this.busy) return;
    if (!this.settings.eulaAccepted) { this.problem = { key: 'errEula' }; this.changed(); return; }
    this.log = [];
    this.players.clear();
    this.cancelled = false;
    this.set('preparing', { problem: null, notice: null, step: { key: 'stepReady', percent: null } });
    try {
      let cmd, args, version;
      if (this.launch) ({ cmd, args } = this.launch);
      else {
        const srv = await this.prepareServer();
        version = srv.version;
        if (srv.beta) this.notice = { key: 'noteBeta', args: { version: version.id } };
        cmd = await this.prepareJava(srv.java);
        args = ['-Xms1G', `-Xmx${this.settings.ram}G`, '-jar', srv.jar, 'nogui'];
      }
      await this.writeConfig();
      if (this.cancelled) return this.set('off', { step: null });
      if (version) {
        // Official and Paper-style servers store worlds differently, so keep a copy before switching.
        const before = this.settings.worldVersions[this.settings.world];
        const { type } = this.settings;
        const pluginStyle = (t) => !!t && t !== 'vanilla';
        if (before && pluginStyle(before.type) !== pluginStyle(type) && (await exists(path.join(this.serverDir, this.settings.world)))) {
          this.progress('stepSwitch');
          await this.zipWorld();
        }
        this.settings.worldVersions = { ...this.settings.worldVersions, [this.settings.world]: { id: version.id, releaseTime: version.releaseTime, type } };
        this.writeSettings();
      }
      this.set('starting', { step: { key: 'stepWorld', percent: null } });
      this.spawnServer(cmd, args);
    } catch (e) {
      console.error(e);
      this.set('off', { step: null, problem: describe(e) });
    }
  }

  spawnServer(cmd, args) {
    const p = spawn(cmd, args, { cwd: this.serverDir, windowsHide: true });
    this.proc = p;
    this.exited = new Promise((r) => { this.markExited = r; });
    p.stdin.on('error', () => {});
    const feed = (stream) => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (d) => {
        buf += d;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        lines.forEach((l) => l && this.onLine(l));
      });
    };
    feed(p.stdout); feed(p.stderr);
    let done = false;
    const end = (code, err) => {
      if (done) return;
      done = true;
      const wanted = this.state === 'stopping';
      this.proc = null;
      this.players.clear();
      if (!wanted && !this.problem) this.problem = err ? { key: 'errLaunch', args: { message: err.message } } : { key: 'errCrash', args: { code } };
      this.set('off', { step: null });
      this.markExited();
      this.emit('exit');
    };
    p.on('error', (e) => end(null, e));
    p.on('close', (c) => end(c));
  }

  onLine(line) {
    this.log.push(line);
    if (this.log.length > 500) this.log.shift();
    this.emit('log', line);
    const ev = readLine(line);
    if (!ev) return;
    if (ev.type === 'ready' && this.state === 'starting') {
      this.set('on', { step: null });
      this.send('whitelist reload');
      if (this.settings.friendsOnly) this.settings.friends.forEach((n) => this.send(`whitelist add ${n}`));
      this.applyPermissions();
    } else if (ev.type === 'join') { this.players.add(ev.name); this.changed(); }
    else if (ev.type === 'leave') { this.players.delete(ev.name); this.changed(); }
    else if (ev.type === 'saved') this.emit('saved');
    else if (ev.type === 'problem') { this.problem = { key: ev.key }; this.changed(); }
  }

  // Sends only what changed since last time, so changes made inside the game are left alone.
  applyPermissions() {
    const { operators, opPower, pvp, keepItems, world, applied } = this.settings;
    const samePower = applied.opPower === opPower;
    // A new power level only counts when the player is made an operator again.
    applied.operators.filter((n) => !samePower || !operators.includes(n)).forEach((n) => this.send(`deop ${n}`));
    operators.forEach((n) => this.send(`op ${n}`));
    const rules = applied.worlds[world] || { pvp: true, keepItems: false };
    // Paper keeps rules per dimension. Older versions use other names, and simply refuse the unknown one.
    const rule = (name, on) => ['overworld', 'the_nether', 'the_end'].forEach((d) => this.send(`execute in minecraft:${d} run gamerule ${name} ${on}`));
    if (rules.pvp !== pvp) rule('pvp', pvp);
    if (rules.keepItems !== keepItems) { rule('keep_inventory', keepItems); rule('keepInventory', keepItems); }
    this.settings.applied = { operators, opPower, worlds: { ...applied.worlds, [world]: { pvp, keepItems } } };
    this.writeSettings();
  }

  send(cmd) { if (this.proc) this.proc.stdin.write(cmd.replace(/[\r\n]/g, ' ') + '\n'); }

  async stop() {
    if (this.state === 'preparing') { this.cancelled = true; this.progress('stepCancel'); return; }
    if (!this.proc) return;
    if (this.state !== 'stopping') {
      this.set('stopping', { step: { key: 'stepSave', percent: null } });
      this.send('stop');
    }
    const p = this.proc;
    // Saving a big world can be slow; force quit only if it is truly stuck.
    const timer = setTimeout(() => { if (this.proc === p) p.kill('SIGKILL'); }, 90000);
    await this.exited;
    clearTimeout(timer);
  }

  async zipWorld() {
    const { world } = this.settings;
    const dir = this.file('backups');
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const name = `${world} ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}.zip`;
    const out = path.join(dir, name);
    await fsp.mkdir(dir, { recursive: true });
    // Paper-style servers can keep the Nether and the End in their own folders.
    const folders = [];
    for (const f of [world, `${world}_nether`, `${world}_the_end`]) if (await exists(path.join(this.serverDir, f))) folders.push(f);
    try {
      // session.lock is held open by a running server and is not needed in a backup.
      await run(TAR, ['-a', '-cf', out, '--exclude', 'session.lock', '-C', this.serverDir, ...folders]);
      return out;
    } catch (e) {
      await fsp.rm(out, { force: true });
      throw e;
    }
  }

  async backup() {
    if (this.backingUp) throw new AppError('errBackupBusy');
    if (!['off', 'on'].includes(this.state)) throw new AppError('errBackupWait');
    const world = this.settings.world;
    if (!(await exists(path.join(this.serverDir, world)))) throw new AppError('errNoWorld');
    this.backingUp = true;
    const live = this.state === 'on';
    try {
      if (live) {
        this.send('save-off');
        await new Promise((resolve, reject) => {
          const ok = () => { clearTimeout(t); resolve(); };
          const t = setTimeout(() => { this.off('saved', ok); reject(new AppError('errBackupSave')); }, 60000);
          this.once('saved', ok);
          this.send('save-all flush');
        });
      }
      return await this.zipWorld();
    } finally {
      if (live) this.send('save-on');
      this.backingUp = false;
    }
  }
}

module.exports = { Engine, AppError, describe, cleanSettings, mergeProperties, readLine, MAX_RAM };
