// Behaves like the real server's console, so tests need no downloads and no EULA.
const fs = require('fs');
const say = (m) => console.log(`[12:00:00] [Server thread/INFO]: ${m}`);
if (process.argv[2] === 'port') { console.log('[12:00:00] [Server thread/WARN]: **** FAILED TO BIND TO PORT!'); process.exit(1); }
fs.mkdirSync('world', { recursive: true }); fs.writeFileSync('world/level.dat', 'x'); fs.writeFileSync('world/session.lock', '');
setTimeout(() => say('Done (1.234s)! For help, type "help"'), 50);
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  fs.appendFileSync('commands.txt', l + '\n');
  if (l === 'join') { say('Dost_1 joined the game'); say('<Dost_1> Fake joined the game'); }
  if (l === 'leave') say('Dost_1 left the game');
  if (l === 'save-all flush') say('Saved the game');
  if (l === 'crash') process.exit(3);
  if (l === 'stop') { say('Stopping server'); process.exit(0); }
});
