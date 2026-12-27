# Dost Server

One-click Minecraft Java server for you and your friends. Not an official Minecraft product.

- `npm start` runs the app, `npm test` runs the engine tests.
- `npx electron test/screens.js <folder>` clicks through the window with a fake server and saves screenshots.
- `npm run mac` / `npm run win` package it into `dist/`.
- `lib/engine.js` does the work (downloads, settings, start/stop, backup), `main.js` owns the window, `ui/` is the screen.
- `ui/strings.js` holds all text in English (default) and Hinglish. Add new text there in both.
- The server file comes from Mojang and Java from Eclipse Temurin on first start. Neither is bundled. The user must accept the EULA.
- Players can put their own server `.jar` in the server-files folder. The app does not check where it came from; it only reads the version.
- `lib/sources.js` knows where Paper, Purpur and Modrinth plugins come from. Fabric is left out because its mods usually have to be installed by every friend too.
- playit.gg is installed separately by the user; permission to bundle it is unconfirmed.
