# God's Eye View

A real-time 3D view of the Earth showing satellites, aircraft and ships, with satellite pass predictions, switchable optics and a command line that accepts typed or spoken instructions.

**Live site:** https://gods-eye-view-zp59.onrender.com/ (free hosting: the first visit after a quiet period can take about a minute)

![The globe at night over Asia, with satellites, aircraft and shipping lanes, in snapshot mode](docs/gods-eye-view.jpg)

## What it does

- **Satellites.** Orbital elements from CelesTrak are propagated in the browser with SGP4 (`satellite.js`). Satellites inside Earth's shadow are drawn dimmer than sunlit ones. Selecting a satellite draws its orbit as a fading trail, its ground track and the footprint from which it is visible above 10° of elevation, with altitude over one orbit.
- **Pass predictions.** The next passes of any satellite over a chosen city, with rise time, maximum elevation, direction and duration. Predictions are checked against a brute-force search in the test suite.
- **Aircraft.** State vectors from the OpenSky Network, falling back to adsb.lol. Positions are dead-reckoned between ten-second polls.
- **Ships.** Live AIS for Finnish and nearby Baltic waters from Fintraffic Digitraffic, with no key (CC BY 4.0), and worldwide AIS from aisstream.io when `AISSTREAM_KEY` is set. Without a worldwide feed, other seas are filled with generated vessels on real shipping lanes, marked as generated in each vessel's strip; none are generated inside the Baltic, where the live feed reaches.
- **A realistic Earth.** NASA Blue Marble imagery lit by the Sun at its computed position, with relief shading, glint on open water and an atmosphere that turns amber along the terminator. On the night side, NASA Black Marble city lights switch on through dusk, each light at its own moment, so towns come on one by one as night passes over a country and go off again at dawn. A cloud layer drifts slowly; it is a fixed image, not live weather, and can be switched off in Layers.
- **Countries.** Point at a country to name and outline it; click it for its card. Lights can be switched off or on by country ("turn off the lights in India", "black out Tokyo", "lights on everywhere").
- **Daylight map.** The clock carries a small world map showing where it is night now, with the Sun and the camera's position. Drag it to move through the day; double-click to return to now.
- **Routes.** "Flights from Delhi to London" draws the great-circle route as a glowing arc, frames both ends and lists the flights on it; everything else dims while results are shown. In snapshot mode the scheduled airlines on the route (from OpenFlights) are given generated flights; with live data, which carry no destination, aircraft are matched by position on the route corridor and heading towards the destination.
- **Plates, photographs and summaries.** Selecting an object, or going to a country, city or airport, shows a plate drawn at once from the data the page holds: a satellite's orbit to scale against the Earth with its ground track, an aircraft's great-circle route, a vessel's position and course, or a country among its neighbours with a scale bar. Where Wikipedia can be reached, a photograph and short summary are laid over the plate, with a link to the article; each card states what the photograph shows (a Starlink satellite shows the constellation, an aircraft its airline, a vessel a typical ship of its type). Inside a Claude artifact the frame blocks other websites, so the plates are what appears there.
- **Time.** Times are shown in Indian Standard Time (UTC+05:30) by default. Select the clock to switch between IST and UTC; the choice is remembered. Calculations are done in UTC throughout.
- **Tools.** Find (fuzzy search by name, callsign or NORAD number), Layers, Passes, Statistics (orbit regimes, altitude histogram, frame cost) and Optics (normal, night vision, thermal, CRT). One panel is open at a time.
- **Plain-English questions, on the device.** A built-in interpreter (`src/intent.js`) reads intent, objects, places, quantities and time from ordinary sentences, with no API key and no network. It knows every country outline (Natural Earth 1:50 million), 3,142 airports by name, city and IATA code, 519 airlines, seas, straits and launch sites, and it accepts coordinates and forgives misspellings. Results are marked on the globe and listed under the command line. Examples:
  - "what is above me", "which satellites are above Tokyo"
  - "how many planes are over France", "count ships near the Suez Canal", "satellites within 500 km of London"
  - "the five highest satellites over India", "closest plane to me", "oldest satellite", "newest Starlink satellite"
  - "flights from London to New York", "Emirates flights", "flights to Dubai"
  - "when does the ISS pass over Delhi", "can I see the ISS from Sydney tonight"
  - "only Chinese satellites", "show military satellites", "hide Starlink", "show all satellites"
  - "fast forward 3 hours", "rewind half an hour", "where will the ISS be in 2 hours", "back to now"
  - compound requests: "fly to Tokyo and switch to thermal, then speed 60"
- **An assistant for everything else (optional).** When an assistant is configured on the server, anything the interpreter cannot read is passed to it, and it can call the interpreter itself as a tool. Free options are supported: Google Gemini (free tier), Groq, OpenRouter free models, and Ollama on your own machine; Anthropic's Claude is supported as a paid option. The status under the command line names the assistant in use. Press **V** to speak.
- **Snapshot mode.** When live feeds cannot be reached, the page uses its embedded catalogue: 15,913 active satellites from CelesTrak (catalogue as mirrored at 00:24 UTC on 25 October 2026; the median element epoch is 04:22 UTC on 24 October) with owner and launch date from SATCAT, propagated with SGP4. Aircraft are generated on the real OpenFlights network (65,636 routes, real airlines and airports) with climb and descent profiles; ships are generated along real shipping lanes. The interface labels this as SNAPSHOT and says which parts are generated. Elements age: after about two weeks, positions drift noticeably. `npm run refresh-data` rebuilds the packs from the public mirrors in one step (it needs git and Python 3); rebuilding twice from the same mirror state gives byte-identical packs.
- **Guide.** A walkthrough (GUIDE, top left) explains the globe, the data source, time, the command line and the tools.
- **Rendering.** The whole catalogue is propagated in a Web Worker; the main thread blends the two latest frames, so motion stays smooth at any speed. Satellites leave short fading trails along their direction of travel, bright objects bloom, and satellites in Earth's shadow are drawn dimmer.
- **Identity.** The mark (`public/logo.svg`) is a G drawn as an orbit, with a satellite in its opening and the Earth at dawn in the centre. The loading screen opens as a widening circle onto the globe, and a bearing ring frames the Earth with a marker in the true direction of the Sun (`src/brand.js`).
- **Sharpness.** The scene is drawn at the screen's own resolution and only drops while frames are late. On larger screens 8K day and night imagery replaces the 4K set shortly after the page opens; very near the ground, city lights are broken into separate lamps, which is illustrative detail beyond the imagery.
- **Interface.** Near-solid ink-blue panels at the edges, one accent (the coral of dawn on the terminator) for selection and action, and cards that lead with the three figures that matter for each kind of object. Camera moves follow great circles with eased timing; the globe turns slowly on its own after 25 seconds without input. The command line keeps a history (Up and Down).

Keyboard: `/` find, `Enter` command line, `Space` pause, `F` follow, `L` `P` `S` `O` panels, `1`–`4` optics, `H` whole globe, `Esc` close, `?` all shortcuts.

## Run locally

```bash
npm install
cp .env.example .env        # optional; put keys in .env, never in .env.example
npm run dev                 # development: starts the page and the API server together
npm run app                 # or: build once and serve the finished site on http://localhost:8787
```

Opening `index.html` directly or with a preview such as Live Server does not work: the page needs its server. The server listens on this computer only unless `HOST=0.0.0.0` is set (the Dockerfile sets it).

| Variable | Purpose | Needed for |
| --- | --- | --- |
| `HOST` | Address to listen on; default `127.0.0.1` (this computer only) | Hosted deployments |
| `AISSTREAM_KEY`, `AISSTREAM_BASE` | Worldwide vessels. aisstream.io ends its service on 31 December 2026; the second names a compatible service (untested) | Ships outside the Baltic |
| `DIGITRAFFIC` | Set to `off` to stop requesting the Baltic AIS feed | Optional |
| `GEMINI_API_KEY` | Free assistant through Google Gemini (recommended) | Assistant |
| `LLM_PROVIDER` | `gemini`, `groq`, `openrouter`, `ollama`, `anthropic`, `openai` or `none`; chosen from the key present if unset | Optional |
| `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY` | Override the model, address or key of the chosen provider | Optional |
| `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY` | Keys for the other providers | Assistant |
| `COMMAND_RATE`, `COMMAND_WINDOW_S` | Assistant requests allowed per address per window (default 60 per 600 s) | Optional |
| `COMMAND_TOTAL` | Assistant requests allowed for all addresses together per window (default five times `COMMAND_RATE`) | Optional |
| `TRUST_PROXY` | Set to `1` behind a hosting proxy so limits use the real client address | Hosted deployments |
| `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` | OpenSky API client for higher rate limits | Optional |

Without any keys the app runs with live satellites and aircraft, and the built-in interpreter answers questions. The status under the command line reads "Built-in understanding".

### Free assistant with Google Gemini

1. Create a key at [Google AI Studio](https://aistudio.google.com/apikey).
2. Set `GEMINI_API_KEY` on the server (in `.env`, or in the Render dashboard) and restart.
3. Run `GEMINI_API_KEY=... npm run check:assistant`. It sends one real request with a tool call and the tool's result, and prints both replies, so the provider's format is confirmed before deployment.
4. Open `/api/health`: it should report `"assistant": true` and `"provider": "Gemini"`. The status under the command line reads "Gemini connected".

The default model is `gemini-3.5-flash-lite`, with `gemini-3.8-flash` as the spare: on a free key on 26 December 2026 the lite model began to answer in about 2 s, the other took 7 s to over 25 s. Free-tier limits are set by Google and change; requests beyond them are refused until the limit resets, and the built-in interpreter keeps working meanwhile. Google states that free-tier content may be used to improve its products, so do not send confidential material through a free key. Gemini 3 models may attach extra fields (thought signatures) to tool calls; the relay carries them back unchanged on the next request. Google's documentation does not state their exact form for the OpenAI-compatible endpoint, which is why the check command above exists. Real requests, including tool calls, were made successfully on 26 December 2026.

Other free routes: `GROQ_API_KEY` (Groq), `OPENROUTER_API_KEY` (OpenRouter models ending in `:free`), or `LLM_PROVIDER=ollama` with [Ollama](https://ollama.com) running locally (`ollama pull qwen2.5:7b`; no key and no data leaves the machine, but it cannot serve a public deployment unless the server can reach it). Open models receive a shorter tool list and stricter instructions, which makes their tool calls more reliable.

**If prompts do not work on your deployment:** check `/api/health`. `"assistant": false` means no assistant is configured or it cannot be reached; `assistant_problem` says why. The built-in interpreter still covers the examples above. `npm run dev` starts the API server too, and restarts it when `.env` changes.

## Deploy

The server holds a WebSocket open to the AIS feed, so it needs a host that runs a long-lived process. Serverless platforms such as Vercel are not suitable.

- **Render:** New → Blueprint → this repository. `render.yaml` builds the Dockerfile, sets the health check to `/api/health` and asks for the keys.
- **Railway or Fly.io:** both build the `Dockerfile` directly. Set `TRUST_PROXY=1` and the keys you need.
- **Any Docker host:** `docker build -t gev . && docker run -p 8787:8787 --env-file .env gev`

The production image installs one runtime package (`ws`, 236 KB). The client libraries are bundled at build time.

## Security

- Keys stay on the server, in `.env`. They are never sent to the browser, and a test keeps them out of `.env.example`.
- The server listens on this computer only by default, and refuses requests from other websites and forged host names, so another page cannot spend your key.
- The assistant relay uses fixed models and a token budget, validates message shapes, refuses bodies over 12 MB, limits each address and limits all addresses together.
- A Content-Security-Policy allows scripts only from this server. Text from feeds, Wikipedia and the assistant is escaped before display.
- Static files cannot be read outside the build folder.
- There is no login: anyone who can open a published copy can use its assistant, within the limits.

## Tests

```bash
npm test          # all suites; end-to-end tests need Chrome (set CHROME_PATH if it is not found)
```

| Suite | Tests | Covers |
| --- | --- | --- |
| Unit | 128 | Geodesy against geographiclib (WGS84) and PyEphem reference values; SGP4 shells, periods (Kepler's third law), vis-viva speeds; pass prediction against a 2 s brute-force scan; the fast coordinate path against the exact conversion; traffic models; the interpreter against the real catalogue, airports and country outlines (counts checked by independent recomputation, superlatives, passes, filters, flights, time, compound requests, misspellings, and a battery of 60 everyday phrasings); tool schemas; assistant providers; photograph lookups; the propagation step and frame blending against exact SGP4; great circles; flights between two cities, the live-aircraft corridor and lights by country |
| Integration | 23 | The server against mock CelesTrak, OpenSky, adsb.lol, Anthropic and OpenAI-compatible (Gemini, Groq, OpenRouter, Ollama) services: request and reply translation, provider choice, Digitraffic vessels, merging, classification, caching, unit conversion, fallback, path traversal, rate limiting, body limits, headers, health |
| End-to-end | 30 | The built page in headless Chrome: boot on the embedded catalogue, generated mode, plain-English questions with results on the globe, the guide, rendering (pixel checks), clock accuracy, tracking, clicking an aircraft, search, passes, keyboard shortcuts, layers, phone layout, script time per frame, live mode against mock feeds including the Claude and Ollama fallbacks, photographs and summaries with Wikipedia replaced by a fixture, plates with it blocked, the IST clock, the propagation worker against exact positions, and live Baltic vessels; the realistic Earth's imagery, country naming under the pointer, lights by country and the Delhi–London route |

See [TESTING.md](TESTING.md) for the latest results and the defects the tests found.

## Architecture

```
browser                                     server.mjs
───────                                     ──────────
main.js     render loop, picking, panels  ─► /api/tle       CelesTrak (cached 2 h)
globe.js    land, coast, borders, sky     ─► /api/aircraft  OpenSky, then adsb.lol (cached 10 s)
layers.js   GPU point sprites             ─► /api/ships     Digitraffic (Baltic, cached 30 s) and aisstream.io relay
passes.js   passes, tracks, footprints    ─► /api/command   assistant relay (llm.mjs; limited)
sat-worker.js, sat-step.js  SGP4 off the main thread, frame blending
plates.js   orbit, route and outline plates
post.js     optics pass                   ─► /api/health    status for hosting checks
intent.js   plain-English interpreter
gazetteer.js countries, airports, places
commands.js tool schemas for the assistant
media.js    photographs and summaries from Wikipedia
time.js     IST and UTC display
tour.js     guided walkthrough
data/       live providers, embedded packs, generated traffic
```

## Data sources and terms

Vessel data for the Baltic: Source: Fintraffic / digitraffic.fi, licence CC 4.0 BY. CelesTrak, the OpenSky Network, adsb.lol, aisstream.io and Fintraffic each publish terms of use and rate limits; check them before a public deployment. Positions are for visualisation only and must not be used for navigation. Land and borders: Natural Earth via `world-atlas` (public domain). Airports, airlines and routes: OpenFlights (Open Database Licence). Satellite elements: CelesTrak via public mirrors; metadata from SATCAT. Photographs and summaries: Wikipedia and Wikimedia Commons, under their individual licences; each card links to its article. Earth imagery: NASA Blue Marble and Black Marble (public domain), with water, relief and cloud maps as packaged in the three-globe project (MIT); see `src/textures/README.txt`. The 8K set in `public/textures` is built from NASA originals by `tools/build-textures.py`.

## Licence

The source code is released under the [MIT Licence](LICENSE). Data, imagery and fonts keep the terms of their sources, listed above.
