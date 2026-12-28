# WorldDrive 3D — Fiat Punto (`IL 04 DOE`) Multiplayer

Open-world 3D real-world driving & exploration game built with **Three.js + TypeScript + Vite**, powered by **100% free OpenStreetMap APIs** (OpenFreeMap, Overpass, Komoot Photon / Nominatim, AWS Terrain DEM) and **serverless WebRTC P2P multiplayer (`trystero`)**.

No backend server, no database, and no paid API keys required!

- **Repository:** https://github.com/axb080/slopeai
- **Live Game (GitHub Pages):** https://axb080.github.io/slopeai/
- **Direct Multiplayer Room (Fetești):** https://axb080.github.io/slopeai/?room=fetesti-doe

## Local Play

Double-click **`start.bat`** or run:

```bash
npm install
npm run dev
```

## GitHub Pages Hosting (Auto-Deploy)

1. Ensure the repo **`axb080/slopeai`** visibility is **Public** (required for free GitHub Pages).
2. Go to [Settings → Pages](https://github.com/axb080/slopeai/settings/pages) and set **Source: `GitHub Actions`**.
3. Every push to `main` (or double-clicking **`deploy-github.bat`**) automatically builds and publishes to **https://axb080.github.io/slopeai/**.
4. Share **`https://axb080.github.io/slopeai/?room=fetesti-doe`** with friends — everyone joins the same WebRTC P2P room with custom car colors & plates, nametags, horn sync, minimap blips, solid collisions, 1-click teleport (`TP`), and live chat (`Y`).

## Controls

- `W A S D` / Arrows — Drive / Walk
- `Space` — Handbrake drift / Jump
- `F` — Enter / Exit Fiat Punto
- `H` — Horn (syncs to nearby friends, startles birds & pedestrians)
- `G` — Greet nearby pedestrian
- `T` — Cycle weather (`Midday` / `Golden Evening` / `Overcast` / `Rain` / `Night`)
- `Q / E` — Look left / right (or manual shift when enabled)
- `N` — Multiplayer room, profile, paint color & invite link
- `Y` — In-game P2P chat
- `M` — Global search & teleport (OpenStreetMap Photon / Nominatim)
- `R` — Repair & recover onto dry road (resets wanted stars)
- `V` — Camera (`Chase` / `Hood` / `Orbit`)
- `P` — Photo Mode · `F3` — Telemetry · `Esc` — Settings
