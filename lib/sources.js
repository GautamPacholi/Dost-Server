// Where each kind of server and the plugins come from. All of these are the projects' own services.
const PAPER = 'https://fill.papermc.io/v3/projects/paper';
const PURPUR = 'https://api.purpurmc.org/v2/purpur';
const MODRINTH = 'https://api.modrinth.com/v2';
const LOADERS = ['paper', 'purpur', 'spigot', 'bukkit'];

const servers = {
  paper: {
    versions: async (json) => Object.values((await json(PAPER)).versions).flat(),
    // Prefer a build marked stable; a brand new Minecraft version may only have beta builds.
    build: async (json, version) => {
      const all = await json(`${PAPER}/versions/${encodeURIComponent(version)}/builds`);
      const b = all.find((x) => ['STABLE', 'RECOMMENDED'].includes(x.channel)) || all[0];
      const f = b.downloads['server:default'];
      return { build: b.id, beta: !['STABLE', 'RECOMMENDED'].includes(b.channel), url: f.url, hash: f.checksums.sha256, algo: 'sha256' };
    },
  },
  purpur: {
    versions: async (json) => (await json(PURPUR)).versions,
    build: async (json, version) => {
      const b = await json(`${PURPUR}/${encodeURIComponent(version)}/latest`);
      return { build: b.build, beta: false, url: `${PURPUR}/${encodeURIComponent(version)}/${b.build}/download`, hash: b.md5, algo: 'md5' };
    },
  },
};

const plugins = {
  // Only plugins that work on this version and that friends do not need to install themselves.
  search: async (json, query, version) => {
    const facets = [['project_type:plugin'], LOADERS.map((l) => `categories:${l}`), [`versions:${version}`], ['client_side:optional', 'client_side:unsupported']];
    const q = new URLSearchParams({ query, limit: '12', index: query ? 'relevance' : 'downloads', facets: JSON.stringify(facets) });
    return (await json(`${MODRINTH}/search?${q}`)).hits.map((h) => ({ id: h.project_id, title: h.title, about: h.description, downloads: h.downloads }));
  },
  find: async (json, id, version) => {
    const q = new URLSearchParams({ loaders: JSON.stringify(LOADERS), game_versions: JSON.stringify([version]) });
    const list = await json(`${MODRINTH}/project/${encodeURIComponent(id)}/version?${q}`);
    const v = list.find((x) => x.version_type === 'release') || list[0];
    if (!v) return null;
    const f = v.files.find((x) => x.primary) || v.files[0];
    if (!f || !f.url.startsWith('https://cdn.modrinth.com/')) return null;
    return { url: f.url, name: f.filename, hash: f.hashes.sha512, needs: v.dependencies.filter((d) => d.dependency_type === 'required' && d.project_id).map((d) => d.project_id) };
  },
  title: async (json, id) => (await json(`${MODRINTH}/project/${encodeURIComponent(id)}`)).title,
};

module.exports = { servers, plugins };
