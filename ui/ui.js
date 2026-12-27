const $ = (id) => document.getElementById(id);
const form = $('form').elements;
const POWER = { off: 'startServer', preparing: 'cancel', starting: 'stopServer', on: 'stopServer', stopping: 'stoppingButton' };
let now;
let lang = 'en';
let localProblem = null; // a problem found by this screen, not by the server
let backupNote = null;
const t = (key, args) => strings.translate(lang, key, args);
const say = (m) => (m ? t(m.key, m.args) : '');

async function call(name, arg) {
  const r = await dost[name](arg);
  if (!r.ok) throw Object.assign(new Error(r.error.key), { info: r.error });
  return r.value;
}
function showProblem() {
  const text = say(localProblem || now.problem);
  $('problem').textContent = text;
  $('problem').hidden = !text;
}
function showBackupNote(m) { backupNote = m; $('backupMsg').textContent = say(m); }

const versionName = (v) => (v.startsWith('file:') ? t('myFile', { name: v.slice(5) }) : v);

// Shows files from the server files folder at the top of the version list.
async function loadFiles() {
  const files = (await call('files')).map((n) => 'file:' + n);
  const v = form.version;
  const chosen = v.value;
  for (const o of [...v.options]) if (o.value.startsWith('file:') && !files.includes(o.value) && o.value !== chosen) o.remove();
  for (const f of files) if (![...v.options].some((o) => o.value === f)) v.add(new Option(versionName(f), f), 1);
  v.value = chosen;
}

// ---------- versions and plugins ----------
async function loadVersions() {
  const v = form.version;
  const chosen = v.value;
  let list;
  try { list = await call('versions'); } catch { return; /* Offline: "Latest" stays, and Start explains the problem. */ }
  for (const o of [...v.options]) if (o.value && !o.value.startsWith('file:')) o.remove();
  for (const id of list) v.add(new Option(id, id));
  v.value = chosen;
  if (v.selectedIndex < 0) { v.value = ''; await save(); }
}

let pluginNote = null;
let found = null; // { query, hits }
let mine = [];
function showPluginNote(m) { pluginNote = m; $('pluginMsg').textContent = say(m); }
function lockPlugins() { $('pluginBox').querySelectorAll('.plugins button').forEach((b) => { b.disabled = now.state !== 'off' || now.busy; }); }

function pluginRow(title, about, label, onClick) {
  const li = document.createElement('li');
  const text = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = title;
  text.append(name);
  if (about) { const p = document.createElement('p'); p.textContent = about; text.append(p); }
  const b = document.createElement('button');
  b.textContent = t(label);
  b.setAttribute('aria-label', `${t(label)}: ${title}`);
  b.onclick = onClick;
  li.append(text, b);
  return li;
}

function showPlugins() {
  const rows = mine.map((p) => pluginRow(p.title, '', 'remove', () => changePlugin('removePlugin', p.file)));
  if (!rows.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = t('noPlugins'); rows.push(li); }
  $('installed').replaceChildren(...rows);
  $('foundTitle').textContent = t(found && found.query ? 'results' : 'popular');
  $('found').replaceChildren(...(found ? found.hits : []).map((h) => pluginRow(h.title, h.about, mine.some((p) => p.id === h.id) ? 'update' : 'install', () => changePlugin('installPlugin', h.id))));
  lockPlugins();
}

async function changePlugin(action, arg) {
  showPluginNote(null);
  try {
    const names = await call(action, arg);
    if (action === 'installPlugin') showPluginNote({ key: 'pluginAdded', args: { names: names.join(', ') } });
  } catch (e) { showPluginNote(e.info); }
  mine = await call('plugins');
  showPlugins();
}

let searchTurn = 0;
async function searchPlugins() {
  const turn = ++searchTurn;
  const query = $('pluginQuery').value.trim();
  showPluginNote({ key: 'searching' });
  try {
    const hits = await call('searchPlugins', query);
    if (turn !== searchTurn) return;
    found = { query, hits };
    showPluginNote(hits.length ? null : { key: 'noResults' });
  } catch (e) { if (turn !== searchTurn) return; found = null; showPluginNote(e.info); }
  showPlugins();
}

async function refreshPlugins() {
  if ($('pluginBox').hidden) return;
  mine = await call('plugins');
  showPlugins();
}

function setLanguage(l) {
  lang = l;
  document.documentElement.lang = l === 'en' ? 'en' : 'hi-Latn';
  document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t, { port: now.settings.port }); });
  document.querySelectorAll('[data-t-hint]').forEach((el) => { el.placeholder = t(el.dataset.tHint); });
  document.querySelectorAll('[data-t-label]').forEach((el) => { el.title = t(el.dataset.tLabel); el.setAttribute('aria-label', el.title); });
  document.querySelectorAll('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.lang === l));
  for (const o of form.version.options) if (o.value) o.textContent = versionName(o.value);
  $('langs').setAttribute('aria-label', t('language'));
  showBackupNote(backupNote);
  showPluginNote(pluginNote);
  showPlugins();
  show(now);
}

function fillSettings(s) {
  const v = form.version;
  if (s.version && ![...v.options].some((o) => o.value === s.version)) v.add(new Option(versionName(s.version), s.version));
  for (const k of ['type', 'version', 'world', 'gamemode', 'difficulty', 'maxPlayers', 'port', 'ram']) form[k].value = s[k];
  form.friendsOnly.checked = s.friendsOnly;
  form.operators.value = s.operators.join(', ');
  form.opPower.value = s.opPower;
  $('opBox').hidden = !s.operators.length;
  form.pvp.checked = s.pvp;
  form.keepItems.checked = s.keepItems;
  form.friends.value = s.friends.join('\n');
  $('pluginBox').hidden = s.type === 'vanilla';
  $('friendsBox').hidden = !s.friendsOnly;
  $('ramOut').textContent = `${s.ram} GB`;
  $('invite').value = s.inviteAddress;
  $('copyInvite').disabled = !s.inviteAddress;
  $('portHint').textContent = t('playit3', { port: s.port });
}

function show(s) {
  now = s;
  document.body.dataset.state = s.state;
  $('state').textContent = t(s.state);
  $('power').textContent = t(POWER[s.state]);
  $('power').disabled = s.state === 'stopping' || s.busy;
  lockPlugins();
  // The main progress bar can be scrolled out of view, so repeat it beside the plugins.
  if (s.busy && s.step) $('pluginMsg').textContent = s.step.percent == null ? say(s.step) : `${say(s.step)}: ${s.step.percent}%`;
  $('work').hidden = !s.step;
  if (s.step) {
    $('step').textContent = s.step.percent == null ? say(s.step) : `${say(s.step)}: ${s.step.percent}%`;
    if (s.step.percent == null) $('bar').removeAttribute('value'); else $('bar').value = s.step.percent;
  }
  if (s.state !== 'off') localProblem = null;
  showProblem();
  $('notice').hidden = !s.notice;
  $('notice').textContent = say(s.notice);
  $('lan').textContent = s.lan || t('noWifi');
  $('copyLan').disabled = !s.lan;
  $('fields').disabled = s.state !== 'off' || s.busy;
  $('editConfig').disabled = s.state !== 'off' || s.busy;
  $('locked').hidden = s.state === 'off';
  $('backup').disabled = !['off', 'on'].includes(s.state);
  $('count').textContent = s.state === 'on' ? `${s.players.length}/${s.settings.maxPlayers}` : '';
  const items = s.players.length ? s.players : [s.state === 'on' ? t('nobody') : t('serverOff')];
  $('players').replaceChildren(...items.map((t) => { const li = document.createElement('li'); li.textContent = t; li.classList.toggle('none', !s.players.length); return li; }));
}

function addLog(line) {
  const el = $('log');
  const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  el.append(line + '\n');
  while (el.childNodes.length > 500) el.firstChild.remove();
  if (atEnd) el.scrollTop = el.scrollHeight;
}

const names = (text) => text.split(/[\s,]+/).filter(Boolean);
async function save() {
  try {
    fillSettings(await call('save', {
      type: form.type.value, version: form.version.value, world: form.world.value, gamemode: form.gamemode.value, difficulty: form.difficulty.value,
      maxPlayers: form.maxPlayers.value, port: form.port.value, ram: form.ram.value, friendsOnly: form.friendsOnly.checked,
      operators: names(form.operators.value), opPower: form.opPower.value, pvp: form.pvp.checked, keepItems: form.keepItems.checked,
      friends: names(form.friends.value), inviteAddress: $('invite').value,
    }));
  } catch (e) { localProblem = e.info; showProblem(); }
}

async function copy(btn, text) {
  await call('copy', text);
  btn.textContent = t('copied');
  setTimeout(() => { btn.textContent = t('copy'); }, 1500);
}

async function begin() {
  localProblem = null;
  await save();
  if (now.settings.friendsOnly && !now.settings.friends.length) { localProblem = { key: 'friendsEmpty' }; return showProblem(); }
  $('log').textContent = '';
  await call('start');
}

$('form').addEventListener('change', async (e) => {
  await save();
  if (e.target === form.type) await loadVersions();
  if (e.target === form.type || e.target === form.version) { found = null; await refreshPlugins(); if (!$('pluginBox').hidden) searchPlugins(); }
});
$('pluginForm').addEventListener('submit', (e) => { e.preventDefault(); searchPlugins(); });
$('openPlugins').onclick = () => call('openPlugins');
$('form').addEventListener('submit', (e) => e.preventDefault());
form.ram.addEventListener('input', () => { $('ramOut').textContent = `${form.ram.value} GB`; });
$('invite').addEventListener('change', save);
$('invite').addEventListener('input', () => { $('copyInvite').disabled = !$('invite').value.trim(); });
$('copyLan').onclick = (e) => copy(e.target, now.lan);
$('copyInvite').onclick = async (e) => { await save(); copy(e.target, $('invite').value); };
$('playit').onclick = () => call('link', 'playit');
$('readEula').onclick = () => call('link', 'eula');
function showConfigError(e) { $('configError').textContent = e ? say(e.info) : ''; $('configError').hidden = !e; }
$('editConfig').onclick = async () => {
  await save();
  try {
    const text = await call('readConfig');
    $('configText').value = text;
    // The server itself adds the full list of options the first time it runs.
    $('configFirst').hidden = /^motd=/m.test(text);
    $('accountOff').hidden = now.settings.accountCheck;
    showConfigError(null);
    $('config').showModal();
    $('configText').setSelectionRange(0, 0);
    $('configText').focus();
  } catch (e) { localProblem = e.info; showProblem(); }
};
$('configNo').onclick = () => $('config').close();
$('configYes').onclick = async () => {
  try { fillSettings(await call('saveConfig', $('configText').value)); $('config').close(); } catch (e) { showConfigError(e); }
};
$('openFiles').onclick = () => call('openFiles');
$('officialFile').onclick = () => call('link', 'serverFile');
window.addEventListener('focus', () => { loadFiles(); refreshPlugins(); });
$('folder').onclick = () => call('folder');
// Says what will really be downloaded for the server that is chosen.
function downloadText({ type, version }) {
  if (version.startsWith('file:')) return t('eulaGetFile', { name: version.slice(5) });
  if (type === 'vanilla') return t('eulaGetVanilla');
  return t('eulaGetPlugin', { name: type === 'paper' ? 'Paper' : 'Purpur' });
}
$('power').onclick = () => {
  if (now.state !== 'off') return call('stop');
  if (now.settings.eulaAccepted) return begin();
  $('agree').checked = false; $('eulaYes').disabled = true;
  $('eulaDownload').textContent = downloadText(now.settings);
  $('eula').showModal();
};
$('agree').onchange = (e) => { $('eulaYes').disabled = !e.target.checked; };
$('eulaNo').onclick = () => $('eula').close();
$('eulaYes').onclick = async () => { $('eula').close(); await call('eula'); begin(); };
$('backup').onclick = async () => {
  showBackupNote({ key: 'backingUp' }); $('backup').disabled = true;
  try { showBackupNote({ key: 'backupDone', args: { name: await call('backup') } }); } catch (e) { showBackupNote(e.info); }
  $('backup').disabled = !['off', 'on'].includes(now.state);
};

document.querySelectorAll('[data-lang]').forEach((b) => { b.onclick = () => { setLanguage(b.dataset.lang); call('language', b.dataset.lang); }; });

dost.onChange(show);
dost.onLog(addLog);
(async () => {
  const s = await call('get');
  form.ram.max = s.maxRam;
  now = s;
  setLanguage(s.settings.language); fillSettings(s.settings); s.log.forEach(addLog);
  await loadFiles();
  await loadVersions();
  if (!$('pluginBox').hidden) { await refreshPlugins(); searchPlugins(); }
})();
