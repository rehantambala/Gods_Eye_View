# Test report

## Latest run: 26 December 2026

Node 24, Chrome 159, Apple M4. Unit 128 of 128, integration 23 of 23, end-to-end 30 of 30 (drawn on the graphics card with `GEV_GPU=metal`, in three parallel parts, timing tests alone). Script per frame: 0.26 ms at real time, 2.31 ms at 3,600x. See [REPORT.html](REPORT.html) for the measurements, security review and known limits. The sections below describe the October run.

## October run

Run on 25 October 2026 with Node 22 and headless Chromium (software rendering, two processor cores). Command: `npm test`.

| Suite | Tests | Passed | Failed |
| --- | --- | --- | --- |
| Unit (`tests/unit`) | 104 | 104 | 0 |
| Integration (`tests/integration`) | 18 | 18 | 0 |
| End-to-end (`tests/e2e`) | 19 | 19 | 0 |

Script work per frame on the main thread, with drawing switched off: **3.6–4.5 ms at real time** and **7.5–12.6 ms at 3,600×** for 15,913 satellites and 3,500 aircraft and vessels, across runs (the higher figure in a full run on two shared cores). The catalogue is propagated in a Web Worker (37–69 ms per full step, off the main thread). In the last full run, 17 of 19 browser tests passed; the other two failed on timing (a click aimed while the camera was still moving, and a 12 ms budget that was tighter than one 60 fps frame). Both were corrected and passed when rerun.

## Reference values

Distances are checked against geographiclib on the WGS84 ellipsoid (the app's spherical model agrees within 0.6 %), and sub-solar points against PyEphem (within 0.5°). Pass predictions are checked against a brute-force elevation scan at 2-second resolution (rise and set within 3 s, maximum elevation within 0.2°).

## The command interpreter

The unit suite runs the interpreter against the real embedded catalogue, airports, routes and country outlines. Counts are checked by recomputing them independently (aircraft inside France by point-in-polygon; satellites above 10° from London by elevation), superlatives by direct search, and a battery of 60 everyday phrasings must all be understood. The browser suite asks the built page the same kinds of question, and the live-mode test checks that a request the interpreter cannot read is passed to a mock Claude service, which answers by calling the interpreter as a tool.

## Assistant providers, photographs and time

The relay is tested against mock services for both formats: Anthropic Messages, and the OpenAI chat-completions format used by Gemini, Groq, OpenRouter and Ollama. The tests cover a full tool round trip translated in both directions, provider choice from the keys present (free services first), missing keys reported by `/api/health`, Ollama with no key and with the service stopped, rate-limit and error mapping, and Gemini's reasoning setting. In the browser, a mock Ollama service answers a request the interpreter cannot read by calling the interpreter as a tool.

Photograph lookups are tested without the network: article choice for satellites, constellations, debris, airlines, ship types and places; rejection of disambiguation pages and unrelated search hits; caching; and silent failure when offline. In the browser, Wikipedia is replaced by a local fixture: the dossier and place card show the photograph and summary, a Starlink satellite is labelled as showing the constellation, and with Wikipedia blocked the cards are left out while the dossier still works. The clock is checked to show IST (UTC+05:30) and to switch to UTC.

## Propagation worker, vessels and plates

The propagation step shared by the worker and the main thread is checked against the exact geodetic conversion (latitude within 0.3°, longitude within 0.001°), and blending between frames six minutes apart is checked against an exact propagation of the midpoint (within 60 km along the orbit, 5 km in radius). In the browser, the worker must be running, and once time is paused every drawn satellite sampled must sit within 1 km of an exact propagation of the same instant. The server's Baltic vessel feed is tested against a mock Digitraffic service (field mapping, stale reports dropped, heading 511 treated as unknown, the identifying and compression headers Digitraffic asks for, and an outage giving an empty list). In the browser, a live Baltic vessel is shown with its source, and generated vessels fill other seas without entering the Baltic. Plates are drawn when Wikipedia is blocked, and great circles are checked at their endpoints.

## Realistic Earth, routes and lights

In the browser, all four Earth images must load and the country map must be built; pointing at India names it; "turn off the lights in India" switches its lights off and "lights on everywhere" restores them; "planes from Delhi to London" finds flights, reports the great-circle distance and leaves results highlighted. The interpreter tests check that the route is drawn, the camera is framed between the two cities and far enough out to see both, every flight found leaves Delhi and lands in London, and asking again does not move more aircraft. The corridor test for live aircraft checks a point on the Delhi–London great circle heading for London (accepted), the same point heading away (rejected), a point 450 km off the corridor and a point past London (both rejected).

## Defects found by the tests and fixed

- **Clicks on the globe were swallowed by the message panel.** Once the message list had a background, it and the gaps around the controls took clicks meant for aircraft beneath them. Only the controls themselves now take the pointer.
- **Flights between two cities showed only the destination.** When no generated flight happened to be on the route, the answer flew the camera to London and stopped. The route is now drawn and framed, scheduled airlines on it are given flights, and live aircraft are matched by corridor and heading.

- **The phone test measured a strip mid-animation.** At two to three frames per second under software rendering, the strip's slide-in had not finished after 800 ms, and the failed test left its page open, which starved the next test of processor time. The test now waits for the animation to finish and always closes its page.
- **Worker blending was slower than expected.** `Math.hypot` in the per-satellite blend, a full restyle whenever one satellite changed state, and re-uploading every attribute each frame cost more main-thread time than the old path. Square roots, per-slot restyling and position-only uploads brought blending below 1 % of main-thread time in a profile.

- **Flight replies failed after adding place cards.** A text replacement added a `place` field to the flights handler, where no place is defined; the interpreter test for flights caught it before release.

- **Passes from a gazetteer place.** Place records carried the camera altitude for flying there (2,500 km), which the pass predictor read as the observer's height, so no ISS pass over Delhi was found. The field is now `viewKm`; the test checks the Delhi pass.
- **A bare word matched as a subsequence.** "banana" selected BANGABANDHUSAT-1. Bare words must now appear in a name.
- **Diagonal stripes on land.** The dot pattern scaled its columns by the cosine of each pixel's latitude, which sheared them. It now uses one scale per row.
- **Script time with the full catalogue.** Rewriting all 15,913 satellite markers each frame took about 10 ms; each satellite now keeps a fixed slot and only the slots propagated in that frame are rewritten (14 ms to 4 ms per frame). The propagation share at high speed adapts to the device.

- **Fast-forward lost time on slow devices.** Each frame's step was capped at 0.1 s, so at 600× a slow frame advanced at most 60 s. The step now follows the wall clock.
- **Real-time clock drift.** The clock fell 5 s behind after loading; at 1× it is now pinned to the wall clock.
- **Script cost.** Converting every satellite to geodetic coordinates every frame took most of the frame. A tested fast path brought script time from 17.4 ms to 3.7 ms.
- **Two expected values in the tests were wrong** (Hyderabad–Singapore distance and the equinox sub-solar longitude). Both were replaced by independent reference values; the code was correct.

## Individual tests
```
PASS  "night vision" calls setOptics
PASS  "NVG" calls setOptics
PASS  "thermal" calls setOptics
PASS  "switch to infrared" calls setOptics
PASS  "crt" calls setOptics
PASS  "normal view" calls setOptics
PASS  "hide ships" calls setLayer
PASS  "show aircraft" calls setLayer
PASS  "hide planes" calls setLayer
PASS  "hide the satellites" calls setLayer
PASS  "show city labels" calls setLayer
PASS  "hide graticule" calls setLayer
PASS  "only starlink" calls setSatFilter
PASS  "show only gps" calls setSatFilter
PASS  "just stations" calls setSatFilter
PASS  "show all" calls setSatFilter
PASS  "pause" calls setTimeScale
PASS  "real time" calls setTimeScale
PASS  "speed 600" calls setTimeScale
PASS  "60x" calls setTimeScale
PASS  "fly to Hyderabad" calls flyTo
PASS  "go to the strait of malacca" calls flyTo
PASS  "zoom to tokyo" calls flyTo
PASS  "singapore" calls flyTo
PASS  "reset" calls flyTo
PASS  "track the ISS" calls track
PASS  "follow starlink-sim 0001" calls track
PASS  "where is hubble" calls track
PASS  "stats" calls openPanel
PASS  "layers" calls openPanel
PASS  pass questions are answered locally
PASS  unknown places and objects are reported, not guessed
PASS  free-form questions fall through to the assistant
PASS  tool schemas are well formed
PASS  executeTool dispatches every tool and rejects unknown ones
PASS  one step agrees with the exact geodetic conversion
PASS  blending stays on the orbit, not on the chord between frames
PASS  blending clamps extrapolation and holds when paused
PASS  great circles: endpoints exact, London to New York bows north
PASS  haversine agrees with WGS84 geodesics within the spherical-earth error
PASS  haversine is symmetric and satisfies the triangle inequality
PASS  bearing gives cardinal directions
PASS  destination inverts bearing and distance
PASS  great-circle interpolation stays on the arc
PASS  scene coordinates round-trip
PASS  sub-solar point agrees with an ephemeris to within half a degree
PASS  the embedded catalogue and network load
PASS  politeness and filler are stripped before parsing
PASS  subjects: kinds, classes, owners, ship types and airlines
PASS  places: countries, cities, airports, coordinates and misspellings
PASS  "what is above me" lists satellites at least 10° up, verified independently
PASS  elevation helper: directly overhead is 90°, the far side of the Earth is below the horizon
PASS  counts inside a country use its outline
PASS  counts within a radius
PASS  superlatives rank and track the winner
PASS  track, describe and answer how high or how fast
PASS  passes: next ISS pass over a city, and an explanation when there can be none
PASS  filters by class and by owner, and clearing them
PASS  flights by airline and by route
PASS  time: shift, rate, pause and return
PASS  compound commands run every clause in order
PASS  places: fly anywhere, set the observer, misspellings are confirmed
PASS  layers, optics and panels
PASS  unknown input is reported as not understood, with a suggestion where possible
PASS  a battery of 60 everyday phrasings is understood
PASS  no keys and no provider means no assistant
PASS  a provider key alone selects that provider, free services first
PASS  Ollama needs no key and uses the compact tool set by default
PASS  missing settings are reported, not thrown
PASS  LLM_MODEL and LLM_API_KEY override the presets
PASS  a full tool round trip translates to chat-completions messages
PASS  replies translate back, including missing ids, bad arguments and reasoning tags
PASS  relay posts to chat completions with a bearer key and maps errors
PASS  the compact tool set keeps only the most useful tools
PASS  Gemini requests use low reasoning effort and a larger budget for thinking
PASS  provider fields on tool calls (such as thought signatures) survive the round trip
PASS  provider fields are removed before a request to Anthropic
PASS  well-known satellites map to their own articles
PASS  constellation members say the image shows the constellation
PASS  unknown satellites are searched, with the class as a labelled fallback
PASS  aircraft and vessels are never presented as photographs of the object itself
PASS  places use their own names; cities can fall back to "city, country"
PASS  summaries: disambiguation refused, long text trimmed, modest originals preferred
PASS  search hits must share a meaningful word with the query
PASS  lookup follows title, then search, then the class article, and caches
PASS  lookup never throws and is silent when disabled or offline
PASS  demo catalogue is deterministic and complete
PASS  every demo element set propagates for a week inside its shell
PASS  orbital periods follow Kepler’s third law
PASS  a geostationary object stays fixed over the ground
PASS  orbital speed matches vis-viva at LEO and GEO
PASS  pass prediction agrees with a brute-force scan
PASS  footprint radius matches the horizon geometry
PASS  ground track is continuous
PASS  regime classification
PASS  per-frame fast conversion matches the exact geodetic conversion
PASS  aircraft move at their ground speed along great circles
PASS  aircraft parameters are realistic
PASS  flights re-route on arrival
PASS  vessels stay near their lanes and move at service speed
PASS  generation is deterministic
PASS  serves the built client and its assets
PASS  unknown paths fall back to the client (single-page routing)
PASS  path traversal cannot read files outside the build
PASS  satellite groups are merged, de-duplicated and classified
PASS  satellite catalogue is cached between requests
PASS  aircraft state vectors are converted to feet and knots
PASS  aircraft fall back to adsb.lol when OpenSky is unavailable
PASS  ships: live Baltic vessels from Digitraffic without any key
PASS  ships: a Digitraffic outage gives an empty list, not an error
PASS  command relay refuses without an API key
PASS  command relay forwards tools in the Messages API shape
PASS  upstream failures return 502 with a JSON error
PASS  health endpoint reports status for hosting checks
PASS  security headers are set on every response
PASS  command relay validates input, caps body size and rate-limits per address
PASS  free providers: the relay translates a full tool round trip for an OpenAI-compatible service
PASS  free providers: Ollama needs no key, and health reports whether it is running
PASS  free providers: a provider without its key is reported in health, not used
PASS  the page boots on the embedded catalogue and draws every layer
PASS  generated mode still works without the catalogue
PASS  plain-English questions are answered on the page without an assistant
PASS  the guide walks through the interface and closes
PASS  the globe is actually rendered (pixel check)
PASS  real-time clock stays on the wall clock; fast-forward advances time
PASS  tracking the ISS selects it, opens the dossier and turns the camera towards it
PASS  clicking an aircraft on the globe selects it
PASS  search finds objects by name and Enter selects the first match
PASS  pass predictions are listed and follow the observer
PASS  keyboard shortcuts: pause, optics, layers panel, escape
PASS  layer and class toggles change what is drawn
PASS  phone layout: no horizontal scroll and controls do not overlap
PASS  script work per frame stays within budget
PASS  live mode uses the server feeds when they are reachable
PASS  a free local assistant (Ollama, OpenAI-compatible) answers what the built-in interpreter cannot
PASS  photographs and summaries appear for selected objects and places; the clock shows IST and switches to UTC
PASS  without Wikipedia a plate drawn from the data stands in for the photograph
```
