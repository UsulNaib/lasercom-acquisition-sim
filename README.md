# Lasercom Acquisition Simulator

A browser-based Monte Carlo simulator for **leader/follower (lead/follow) acquisition** between two optical communication terminals. It is modelled on the time-scheduled, beaconless pointing, acquisition and tracking (PAT) state machine of the public **SDA Optical Communications Terminal (OCT) Standard v3.x**. It covers **space-to-ground** and **space-to-space** links.

**Live app:** https://usulnaib.github.io/lasercom-acquisition-sim/

The simulator estimates the probability that acquisition succeeds, and how long it takes, for a given timing sequence. It includes realistic imperfections and the real pass geometry. The terminal states are simulated over the **whole pass or link window**, so you can see reacquisition after a terminal hits an angular limit, the keyhole or the Sun-exclusion zone.

> Parameter values in the examples are illustrative, not normative. The state machine follows the public description of the standard. Its detection, tracking and loss logic is a model, not a vendor implementation.

## What is simulated

### State machine (per terminal, on its own clock)

| # | State | Behaviour in the model |
|---|-------|------------------------|
| 2 | Standby | The terminal is configured and waits for the commanded common start time `t_START`. |
| 3 | Phase 1A | **The leader scans** an Archimedean spiral (constant linear velocity) over the uncertainty cone `TUC`. **The follower stares** with its acquisition sensor. Each hit corrects the follower's pointing to the measured direction and shrinks its uncertainty. Duration `δA1`. |
| 4 | Phase 1B | The roles reverse: the follower scans its remaining cone (small if it had a hit), and the leader detects and corrects. Duration `δA1B`. |
| 5 | Phase 2 | The leader, the follower or both scan (both only if both can transmit and receive simultaneously). The terminal moves to fine acquisition when the partner falls inside its fine-sensor FOV above the fine-sensor threshold. Timeout `δMax2` leads to Prepare. |
| 6 | Fine acquisition | Narrow communication beam with a small scan until the terminal locks. Closed-loop tracking runs, and once the signal stays above the tracking threshold for the stable time the terminal moves to Communication. Timeout `δMaxFA` leads to Prepare. |
| 7 | Communication | Tracking continues. If the signal stays below the tracking threshold for longer than the loss timeout, the terminal returns to fine acquisition. |
| 9 | Prepare | The terminal waits for the next start slot on the grid `t_START + k·ΩA`, at least `max(δA, settle time)` ahead. With `ΩA = 0` it goes to Stop. |
| 10 | Inhibit *(model addition)* | A terminal's own constraint is violated: elevation, keyhole, Sun exclusion, field of regard, tracking rate or Earth blockage. Its laser is off. When the constraint clears, the terminal goes to Prepare. |

There is **no side channel**. The two terminals interact only through the light they send, and each schedules its phases from its own imperfect clock.

**Warm start:** if a terminal tracked recently and its estimated uncertainty (tracking residual plus growth since the last track) is below a threshold, it skips Phase 1 and starts in Phase 2.

### Swapping leader and follower

Either terminal can lead. On a space-to-ground link, choose **Satellite leads** or **Ground station leads** in the PAT section, or press **⇄ Swap**. Only the roles change; each terminal keeps its own hardware and error parameters. **Compare leader ↔ follower** runs the same test twice with the same random seed, once per choice, and shows the probabilities and acquisition-time CDFs side by side.

### Imperfections

- **Imperfect time synchronisation:** each terminal has a random clock offset and drift. This shifts the phase schedule and also creates a pointing error equal to the LOS angular rate × clock error (up to ~18 µrad per ms for a LEO overhead pass).
- **Pointing errors:** a static bias per axis and white jitter per axis.
- **Old orbit information:** a TLE-based partner ephemeris has an along-track error that grows with TLE age (`σ = a + b·age + c·age²`), plus a cross-track fraction. It is converted to angle with the actual range, so the error drifts along the pass. Alternatively a terminal can use a precise ephemeris error.
- **Fluctuating laser power:** an Ornstein-Uhlenbeck process in dB per transmitter.
- **Atmosphere (S2G)**, set by the **Fried parameter r0**, the **Greenwood frequency fG** and the **isoplanatic angle θ0**. These are given at zenith and 500 nm, then scaled to the laser wavelength and the current elevation (r0 ∝ λ^6/5 sec^-3/5, fG ∝ λ^-6/5 sec^3/5, θ0 ∝ λ^6/5 sec^-8/5). They drive:
  - log-normal **scintillation** in each direction (σI² scaled with sec^11/6), with correlation time τ0 = 0.134/fG;
  - **uplink beam wander**, 0.42 (λ/D)(D/r0)^5/6 per axis, and **turbulent beam spreading**, 1.67 λ/r0. Optional tip/tilt pre-compensation from the downlink leaves only the anisoplanatic part, min(1, (PAA/θ0)^5/6);
  - **angle-of-arrival tilt** at the ground receiver, reduced by the tracking-loop bandwidth relative to the tilt (Tyler) frequency;
  - optional **single-mode-fibre coupling loss**, 10·log10(1 + (D/r0)^5/3), or a fixed AO Strehl ratio;
  - a **daytime sky-background penalty** on the ground sensors, **clouds** as a random on/off blockage process (fraction, mean duration and attenuation), and clear-sky attenuation scaled with airmass.

  **Past passes:** the simulator first tries the archived ensemble, which Open-Meteo accepts for about the last 90 days. If that archive has no data for the period, it falls back automatically. Older passes back to 2016 use Open-Meteo's historical-forecast API: archived deterministic forecasts from the best model for that date, one member, so there is no ensemble spread. The source is chosen automatically from the search start.

  **Cloud forecast:** instead of manual cloud settings, the simulator can use a real forecast for the ground station from the [Open-Meteo](https://open-meteo.com/) **ensemble API**: ECMWF IFS (51 members), GEFS, GEM or ICON EPS. Press *Fetch forecast* after setting the search start to *Now*. The forecast is stored in the configuration JSON, so a run can be repeated with exactly the same data.
  - **Station altitude:** the request includes the station altitude, so Open-Meteo picks the grid point whose terrain height is closest. Cloud cover per pressure level (1000–200 hPa) and the heights of those levels are fetched, and **only cloud at or above the station counts**. A sea of clouds below a mountain observatory does not block the link. Models without level data fall back to counting the part of the low (0–3 km) and mid layers that lies above the station. Humidity and wind for the automatic atmosphere are interpolated to the station height.
  - Cloud between 700 hPa and the station, and from 600 to 400 hPa, is treated as blocking. Within each of those two bands the levels fully overlap; the two bands overlap randomly. Above 300 hPa it is thin cirrus with a small loss.
  - The cover is raised at low elevation with a slant-path factor.
  - The mean blockage duration is cloud size ÷ speed, where the speed combines the wind at 850/500 hPa with how fast the line of sight sweeps through the cloud layer.
  - Each Monte Carlo run uses one ensemble member, so the success probability includes the forecast uncertainty.
  - The pass list shows the ensemble-mean thick-cloud cover at culmination with its 10–90 % range (☁), so you can pick the best pass. A chart shows the forecast along the selected pass.

  Weather data by Open-Meteo.com, licensed under CC BY 4.0. The free API is for non-commercial use.

  **Automatic atmosphere (default on):** the turbulence values are chosen for the selected pass and filled into the form. You can still edit them; editing switches to manual, and ticking the option again recomputes them.
  - Day or night comes from the Sun elevation at culmination. Daytime convection lowers r0 as the Sun rises.
  - The site altitude affects both r0 (night r0 ≈ 7 + 3 × altitude in km, in cm) and the clear-sky loss.
  - With a loaded forecast, the ensemble-median winds near the ground and at 200 hPa give fG = 0.427 v_eff / r0. The ground layer dominates by day, the jet stream at night.
  - Humidity adds haze loss.
  - The isoplanatic angle is 0.314 r0 / h_eff, and scintillation scales with (10 cm / r0)^5/6.
  - The panel shows how each value was derived. These are heuristics calibrated to typical published site values, not a turbulence forecast.

  Profiles (night, day, strong turbulence, broken clouds) fill typical values. These are first-order engineering formulas, not a wave-optics simulation.
- **Point-ahead error**, **centroid errors**, **tracking residual** and **uncertainty growth** after a fix.
- **Gaussian beam link budget:** `P_rx = P_tx · 2/(π w² R²) · A_rx · losses · exp(−2θ²/w²)`, with separate acquisition and communication divergences.

### Geometry

- **Real orbits:** enter a NORAD ID and press *Fetch TLE* (from CelesTrak), import a TLE/3LE text file with *File…* (several satellites per file are fine: the one with the NORAD ID is used, or you pick one), or paste the two lines. SGP4 propagation uses satellite.js.
- **S2G:** lists every pass above the minimum elevation within a configurable search window (default **2 days** after the search start). Pick one from the **Pass** selector; its rise time is saved in the JSON. The chosen pass is sampled at 1 Hz. It shows the ground track, a sky plot, elevation, Sun separation, zenith/off-nadir angle, gimbal rates, range and LOS rate.
- **S2S:** two TLEs, or satellite B derived from A by mean-anomaly, RAAN or inclination offsets. Checks the Earth-grazing altitude, field of regard about a chosen body axis (nadir, zenith, ±velocity, ±cross-track), Sun exclusion and tracking rate in LVLH.
- **Fixed synthetic geometry:** constant range and angular rate, when no orbit is needed.

### Outputs

- P(link established), P(acquired within the requirement, default 100 s), and P(first attempt succeeds), each with Wilson 95 % confidence intervals.
- Acquisition-time CDF, failure causes, cold/warm attempt success, mean availability and mean number of reacquisitions.
- Gantt timeline of both terminals' states, the link-up state and the constraint windows for a selected run.
- State probability versus time over all runs.
- Scan view in angle space: leader and follower spirals per phase, the receivers' boresight error and the hits. Use the time slider to step through.
- Received power and pointing-error traces.
- Per-run table and a results JSON export.

## Configuration files

**Saved setups (in the browser):** the menu at the top left keeps any number of complete configurations in this browser's storage (IndexedDB), including fetched TLEs and weather forecasts. Pick one to switch to it.
- **Save as…** stores the current configuration under a name.
- **Save** writes changes back to the selected setup. A "• (changed)" mark shows unsaved edits, and you are asked before they would be discarded.
- **Rename** and **Delete** manage the selected setup.

The same menu lists the **examples** as templates. An example sets the scenario: link type, terminals, PAT timing, atmosphere settings. It keeps your orbit/TLE, time window, selected pass, ground-station site and weather forecast, so it works with your current data. Setups stay until you delete them or clear the site data. They are tied to this browser and device; use Export/Import JSON to move them elsewhere.

Every parameter is editable in the web interface. Hover over a parameter (or tap the ⓘ on touch screens) to see what it means and how the model uses it. **Export JSON** downloads the configuration and **Import JSON…** loads one back. Missing keys are filled from the defaults, so older files keep working. Example files are in [`presets/`](presets/).

The space terminal and the ground station can also be saved and loaded **on their own**, so you can mix and match hardware across scenarios:

- **Space terminal file** (`"kind": "oct-space-terminal"`): all parameters of one terminal. Use the Import/Export buttons in the *Terminal A* section (or *Terminal B* on a space-to-space link). Importing replaces only that terminal.
- **Ground station file** (`"kind": "oct-ground-station"`): site, elevation limits, atmosphere and the ground terminal. Use the buttons in the *Ground station & limits* or *Terminal B* section on a space-to-ground link.

Missing keys are filled from the defaults. A full configuration file is accepted too: its terminal A or ground station is taken. Examples are in [`presets/parts/`](presets/parts/). The last configuration is also kept in the browser's local storage.

## Run locally

```bash
npm start        # serves the folder on http://localhost:8000 (python3 http.server)
npm test         # node:test unit tests for the simulation core (no dependencies)
```

The app is plain ES modules with no build step. The Monte Carlo runs in a Web Worker. Leaflet (for the map) is loaded from unpkg.

## Project layout

```
index.html, css/style.css     UI shell
src/ui/app.js                 form generation, JSON load/save, TLE fetch, rendering
src/ui/charts.js              canvas charts with hover tooltips (line, stacked area, Gantt, sky plot, scan view)
src/sim/config.js             defaults, form schema, normalisation
src/sim/geometry.js           SGP4, pass search, Sun, constraints
src/sim/pat.js                one Monte Carlo realisation of the PAT state machine
src/sim/montecarlo.js         Monte Carlo driver and statistics
src/sim/linkbudget.js         nominal link budget table
src/sim/worker.js             Web Worker entry
src/vendor/satellite.es.js    satellite.js 5 (MIT)
presets/*.json                example configurations
```

## Deployment

`.github/workflows/pages.yml` runs the tests and publishes the site to GitHub Pages on every push to `main`. In the repository settings, Pages must have **Source: GitHub Actions** selected.

## License

Copyright 2026 UsulNaib. Licensed under the [Apache License, Version 2.0](LICENSE).

The bundled `src/vendor/satellite.es.js` (satellite.js) is under the MIT license; see `src/vendor/LICENSE.md`.
