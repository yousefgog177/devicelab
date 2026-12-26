# GPU dataset, Phase 0: corpus, data and pilot

Date: 2026-12-20 (owner decisions recorded 2026-12-25, §8.1). Status: draft for the owner. Scope: test-emulation fidelity of profile GPUs (layers A–H of `research/gpu-identity-options.md` Part II). This plan does not design or evaluate ways to evade bot, fraud or fingerprinting detection.

**Inputs.**

- `research/gpu-identity-options.md`, in particular §18 (calibration), §19 (validation) and §21 (roadmap).
- `research/decisions.md`: D-002 (M1 profile set), D-011 (GPU identity) and D-013.
- `plans/03-profiles-and-data.md` §1.5, §2 and §5 (GPU part, provenance map and record format).
- `plans/06-graphics.md` Parts B and L.
- `research/data-sources.md` (R3 source ratings), `research/hardware/*.json` and `reference/scenes/manifest.json`.

**Strategy given by the owner.**

1. Start from one owned card, the RTX 5070 Ti in the development PC, plus public data.
2. Infer values for cards that have no measurement, and label every value `measured`, `public` or `inferred`, with a confidence.
3. Grow the dataset later through community submissions.
4. Measure per architecture family, not per card, and use cheap rentals (about $20 per card) for other families.

**Labels used here:**

- *(estimate)*: an devicelab planning estimate, not a measurement or a quoted price.
- **unverified**: could not be confirmed from a fetched source this pass.

All downloads for this plan are in `.cache/sources/gpu-dataset/2026-12-20/`. Earlier caches are cited in place.

---

## 0. Summary

- **Unit of measurement.** The dataset is organised by **architecture family** (for example `nvidia-blackwell`), each with one *anchor* card that is measured.
  - Other cards in the family get `inferred` records. Their values come from the anchor plus `public` spec and capability data, through named rules (§3).
  - Each inferred value has a default confidence that the hold-out validation (§3.4) recalibrates.
  - Inferred values can never carry the `measured` label. The schema rejects it (§3.5).
- **Coverage.** 17 families are listed with a representative card, a route and a cost (§1).
  - On the November 2026 Steam survey, the three NVIDIA RTX generations (Blackwell, Ada, Ampere) each hold about 19% of listed cards. Turing holds about 10%.
  - Every AMD and Intel family holds 3% or less on Steam. Several of them are still required by the M1 profile set (D-002): the Intel iGPU laptop and the AMD desktop.
- **Public data.**
  - **Usable now:** Chromium, ANGLE and Dawn source (BSD-3-Clause), pci.ids (GPL-2.0+ or BSD-3), gpuinfo.org (CC BY 4.0, though bulk access needs the operator's agreement), Blender Open Data (CC0), the Intel media-driver matrix (MIT) and Wikipedia (CC BY-SA 4.0).
  - **Blockers:**
    - Vendor sites. NVIDIA's and Intel's terms forbid automated scraping and data mining, so per-card spec facts must be transcribed by hand with citations, or licensed. AMD's terms could not be fetched.
    - TechPowerUp is behind a bot check.
    - Steam's survey carries "All rights reserved" with no reuse licence.
- **Capture kit v0.1.0 is built and was run** (`research/gpu-dataset/capture-kit/`):
  - It records layers A, B, render, C, D and E, and runs in about **2.2 s** per browser on the RTX 5070 Ti.
  - It ran five times: Edge 159.0.4402.72 three times, Chrome 158.0.8127.109 once and Brave 159.1.101.67 once.
  - All **183 deterministic fields were identical** across the five captures.
  - Edge differs from Chrome and Brave only in HEVC hardware encode answers (4 fields).
- **Pilot record.** `research/gpu-dataset/records/nvidia-blackwell-pilot.json` holds:
  - one non-reference measured record for the RTX 5070 Ti (192 measured, 21 public fields);
  - three inferred records, for the RTX 5080, 5070 and 5060 Ti (185 inferred and 21 public fields each).
  - All of them validate with ajv.
- **Roadmap.** Phase 0 takes about 5–7 weeks and $300–700 of rentals *(estimate)* (§6). It ends when anchors for the P1 families exist and the first hold-out error report has been run.

---

## 1. Architecture coverage plan

### 1.1 Market share

**Source.** Steam Hardware & Software Survey, "All video cards", November 2026 column (https://store.steampowered.com/hwsurvey/videocard/, retrieved 2026-12-20; cached as `steam_hwsurvey_videocard.html`).

**Aggregation method.**

- Rows are summed per family by devicelab.
- Die names were checked in pci.ids where the mapping was not obvious. For example, the RTX 2050 is GA107 (Ampere) at pci.ids lines 13692–13713, and the GTX 1650 is TU117/TU116/TU106 (Turing) at lines 13447–13533.
- Rows the survey does not resolve to one architecture, such as "AMD Radeon Graphics" and "Intel(R) UHD Graphics", are kept as *unattributed*.
- Listed rows total 91.55%; "Other" is 8.49%.

**Biases.**

- Steam samples gaming PCs, so it under-represents office laptops with integrated graphics, Macs and Windows on Arm.
- No public source with a licence that permits reuse was found for GPU share among general browser users. StatCounter reports OS and browser, not GPU, and was not fetched (unverified).

| Family (Dawn `architecture`) | Steam share Nov 2026 (listed rows) | Largest rows |
|---|---|---|
| NVIDIA Ada (`lovelace`) | 18.90% | 4060 Laptop 3.61, 4060 3.44, 4060 Ti 2.22 |
| NVIDIA Ampere (`ampere`) | 18.82% | 3060 3.74, 3050 3.26, 3060 Ti 2.10 |
| NVIDIA Blackwell (`blackwell`) | 18.76% | 5070 3.91, 5060 3.20, 5060 Ti 2.74, 5060 Laptop 2.70, 5070 Ti 1.95 |
| NVIDIA Turing (`turing`) | 9.80% | GTX 1650 2.41, RTX 2060 1.58, GTX 1660 SUPER 1.36 |
| NVIDIA Pascal (`pascal`) | 4.77% | GTX 1060 1.43, GTX 1050 Ti 1.12 |
| AMD APU, unattributed | 3.18% | "AMD Radeon Graphics" 1.70 (RDNA2, RDNA3 or Vega APUs) |
| AMD RDNA2 (`rdna-2`) | 2.92% | RX 6600 0.84, RX 6700 XT 0.56 |
| AMD RDNA4 (`rdna-4`) | 2.84% | RX 9070 XT 1.68, RX 9060 XT 0.92 |
| Intel iGPU, unattributed | 2.56% | "Intel(R) UHD Graphics" 1.24, "Intel(R) Graphics" 0.61 |
| AMD RDNA3 (`rdna-3`) | 2.49% | RX 7800 XT 0.63, RX 7600 0.54, 780M 0.33 |
| AMD GCN 4/5 (`gcn-4`, `gcn-5`) | 2.18% | RX 580 2048SP 0.58, RX 580 0.56 |
| Intel Xe-LP (`gen-12lp`) | 1.77% | Iris Xe 1.77 |
| Intel Gen9/9.5 (`gen-9`) | 1.06% | UHD 620 0.43, UHD 630 0.26 |
| AMD RDNA1 (`rdna-1`) | 0.55% | RX 5700 XT 0.55 |
| Intel Xe-LPG (`xe-lpg`) | 0.29% | "Intel Arc Graphics" 0.29 (Meteor Lake or Arrow Lake iGPU) |
| Intel Arc discrete (Gen12 HP / Xe2 HPG) | below 0.16% (in "Other") | none listed |
| Apple M-series, Qualcomm Adreno X | not in the listed rows | none listed |

**Architecture names.** The names are the ones Dawn reports as `GPUAdapterInfo.architecture`, taken from `src/dawn/gpu_info.json` at Dawn `0538bada`:

| Vendor | Lines in `gpu_info.json` | Architectures |
|---|---|---|
| AMD | 98–106 | GCN 1–5, RDNA 1–4 |
| Intel | 200–210 | Gen 7–11, Gen 12 LP/HP, Xe LPG, Xe 2 LPG/HPG, Xe 3 LPG |
| NVIDIA | 236–249 | Turing to Blackwell |
| Qualcomm | 263–276 | Adreno 4xx–8xx |

- Apple GPUs have no device-ID mapping. Dawn reports the highest Metal "common" family instead (lines 119–129).
- Cached at `.cache/sources/webgpu-tiers/0538bada.../src_dawn_gpu_info.json`.

### 1.2 Routes and their limits

| Route | What it gives | Limits |
|---|---|---|
| **Owned** (the dev PC) | Windows D3D11/D3D12, all three Chromium browsers, native tools | One card. Not a reference host: unlocked clocks and an in-use desktop |
| **Consumer-GPU rental** (RunPod; Vast.ai) | Consumer NVIDIA cards (RTX 3090/4090/5090), cheap | Linux containers with no display. That gives the Vulkan/GL ANGLE paths, not D3D11. Useful for layers B and D per architecture and for Linux profiles. Windows support **unverified**. Vast.ai's pricing page showed no prices to the fetcher. RunPod prices are from the cached page `.cache/sources/gpu-identity-options/ext/runpod_pricing.html` (2026-12-20): RTX 5090 $1.39/h, RTX 4090 $0.89/h, RTX 3090 $0.50/h, RTX A5000 $0.27/h, L4 $0.69/h |
| **Hyperscaler VM, same-architecture datacenter part** | Windows D3D11/D3D12 for the architecture | Datacenter driver branch and a datacenter device name, so the layer-A identity differs from the consumer card. Good for the layer-B numerics and layer-C vendor-level decisions of an architecture; not for the consumer card's identity. List prices are from instances.vantage.sh (third party; OS and region not stated, so assume Linux us-east-1 and add the Windows licence): g4dn.xlarge (T4, Turing) $0.526/h; g5.xlarge (A10G, Ampere) $1.006/h; g6.xlarge (L4, Ada) $0.805/h; g4ad.xlarge (Radeon Pro V520) $0.379/h. AWS G7e (RTX PRO 6000 Blackwell Server Edition) went GA on 2026-01-20; devzero.io lists g7e.2xlarge at $3.3631/h (third party, **unverified**). Azure NVads V710 v5 (AMD Radeon Pro V710, Windows and Linux, fractional GPUs from 1/6) per Microsoft Learn (cached `azure_nvadsv710v5.html`); its architecture is not stated there, RDNA3 is **unverified**, and the price was not fetched |
| **Apple hosts** | macOS, Safari, Chrome on M-series | EC2 Mac: billed per second with a **24-hour minimum allocation** (AWS EC2 Mac page, cached `aws_ec2_mac.html`). Chips: M1 (mac2), M1 Ultra, M2, M2 Pro, M3 Ultra, M4, M4 Pro, M4 Max, M5 Pro and M6 in preview. mac2.metal (M1) is $0.650/h (vantage), so $15.60 minimum. Other chip prices were not fetched |
| **Partner or volunteer** | Any consumer card, iGPUs, laptops, Windows on Arm | Quality varies. Needs the consent flow and anti-poisoning of §5. Before the public launch, only known partners under a written agreement |
| **Purchase (used)** | Exact consumer card on Windows | Hardware cost. Prices below are *(estimate)* **unverified** (no price source fetched) |

**Engineer time.** About 0.5 day per card once the kit is stable: setup, run, review *(estimate)*. The capture itself takes about 3 s in a browser plus about 10 min for the native part and reruns.

### 1.3 Coverage table (priority order)

**Priority rule.**

- **P0:** owned.
- **P1:** at least 15% Steam share, or required by the M1 profile set in D-002 (Intel iGPU laptop, NVIDIA mid-range desktop, AMD desktop, Linux iGPU and discrete).
- **P2:** 2–15%, or needed for macOS profiles.
- **P3:** the rest.

**Costs.** Rental cost = 2–4 h × hourly rate, plus Windows licence uplift where relevant *(estimate)*. Purchase costs are *(estimate, unverified)*.

| P | Family | Representative card (anchor) | Why this card | Route | Est. cost |
|---|---|---|---|---|---|
| P0 | NVIDIA Blackwell | **RTX 5070 Ti** (0x2c05, GB203) | Owned; family shares GB20x SM design (die list in Wikipedia's RTX 50 table) | Owned: pilot done. Second card for hold-out: RTX 5060 or 5070 (most-surveyed Blackwell cards) by volunteer on Windows. Or AWS G7e (GB202) for numerics | $0 owned; hold-out $0 (volunteer) or about $15 (G7e, 4 h) |
| P1 | NVIDIA Ada | RTX 4060 (AD107) | Highest Ada share (4060 + 4060 Laptop 7.05%) and the D-002 placeholder "nvidia-geforce-rtx-4060" | Windows: AWS g6 (L4, AD104) for numerics and vendor decisions. Consumer identity: volunteer or used purchase. Linux: RunPod RTX 4090 $0.89/h | g6 4 h about $5 (+Windows); RunPod about $4; used 4060 about $220 |
| P1 | NVIDIA Ampere | RTX 3060 (GA106) | Largest single non-Blackwell row (3.74%) | Windows: AWS g5 (A10G, GA102). Linux: RunPod RTX 3090 $0.50/h or A5000 $0.27/h | about $5 + $2 |
| P1 | Intel Xe-LP (Gen12 LP) | Iris Xe, Tiger Lake 0x9a49 | 1.77% Steam, the M1 Intel iGPU laptop (D-002), already used by the gpu-lists records | Used laptop (owned validation set) or partner. No rental route found | used i5/i7-11xx laptop about $250 |
| P1 | Intel Xe-LPG | Arc Graphics (Meteor Lake 0x7d55) | M1 alternative Intel iGPU (pins.json) | Used laptop or partner | about $450 |
| P1 | AMD RDNA3 | RX 7600 (Navi 33) | M1 AMD desktop placeholder (pins.json); 2.49% share | Windows: Azure NVads V710 v5 (Radeon Pro V710; architecture **unverified**) for numerics and vendor decisions. Consumer identity: used purchase | Azure price not fetched; used RX 7600 about $200 |
| P2 | NVIDIA Turing | GTX 1650 (TU117) | Largest Turing row (2.41%); the TU117 encoder differs from other Turing parts (NVIDIA matrix, **unverified** for this row) | AWS g4dn (T4, TU104), Windows | about $3 |
| P2 | AMD RDNA2 | RX 6600 (Navi 23) | Largest RDNA2 row; RDNA2 also covers 680M-class APUs (**unverified** per APU) | Used purchase or volunteer | about $150 |
| P2 | AMD RDNA4 | RX 9070 XT (Navi 48) | 1.68%, the largest AMD row | Purchase or volunteer | about $600 new; volunteer preferred |
| P2 | Intel Gen9/9.5 | UHD 620 (Kaby Lake-R) | Office-laptop legacy; Gen9 family in Dawn | Used laptop (cheap) | about $120 |
| P2 | Apple M-series | M1 (mac2.metal), then M3/M4 | macOS profiles (later families in plans/03 §8). Dawn reports the Metal common family, not a device | AWS EC2 Mac (24 h minimum), or a used Mac mini | $15.60 (M1 day); M4 day price not fetched; used M1 mini about $300 |
| P3 | AMD GCN 4/5 | RX 580 (Polaris 20) | 2.18% combined, legacy | Volunteer, or used about $60 | about $60 |
| P3 | NVIDIA Pascal | GTX 1060 | 4.77%, but drivers are in legacy support (**unverified**) | Volunteer | $0 |
| P3 | AMD RDNA1 | RX 5700 XT | 0.55%; g4ad V520 is Navi 12 (**unverified**) | AWS g4ad (Windows) | about $2 |
| P3 | Intel Arc discrete | Arc B580 (Xe2 HPG), A750 (Gen12 HP) | Below 0.16%; distinct Dawn families | Used purchase or volunteer | about $250 / $150 |
| P3 | Intel Xe2/Xe3 LPG | Lunar Lake (0x64xx), Panther Lake (0xb0xx) iGPU | Newest laptops; part of "Intel(R) Graphics" 0.61% (**unverified** attribution) | Partner or volunteer laptop | $0 (partner) |
| P3 | Qualcomm Adreno X (Windows on Arm) | Snapdragon X Elite (Adreno X1) | Windows on Arm profiles; Dawn maps Qualcomm to Adreno 4xx–8xx | No cloud route found. Volunteer, or used Snapdragon X laptop | about $600 |

**Phase 0 budget *(estimate)*.**

- Rentals and VMs for P0–P2: about $60–120.
- Hardware for a minimal owned validation set (Intel Xe-LP laptop, RX 7600, RTX 4060, UHD 620 laptop): about $800.
- Rentals alone stay within the "about $20 per card" target. Purchases are needed only where no rental route exists (Intel iGPUs, consumer AMD) or where the consumer card's layer-A identity matters.

---

## 2. Public data sources

**Column meanings.**

- **Feeds**: which layer the source feeds (A identity and capabilities, B numerics, C decisions, D performance, E video, meta spec facts).
- **Licence / terms**: verified from the source itself on 2026-12-20 unless marked otherwise.

| # | Source | Feeds | Coverage | Update cadence | Access | Licence / terms (verified) | Usable? |
|---|---|---|---|---|---|---|---|
| P1 | Chromium `gpu/config/software_rendering_list.json`, `gpu_driver_bug_list.json` (159.0.8154.112) | C | All vendors; 82 and 236 entries (R3 notes) | Every Chromium milestone | raw.githubusercontent / googlesource at a pinned tag (collector `gpu-lists`) | BSD-3-Clause: `LICENSE` at the tag, cached `chromium_159.0.8154.112_LICENSE` | **Yes** |
| P2 | ANGLE renderer and caps code (a7c66904) | A, C | D3D11, Vulkan, GL, Metal backends | Per Chromium roll | googlesource at the DEPS revision | BSD-3-Clause: `LICENSE` at the revision, cached `angle_a7c66904_LICENSE` | **Yes** |
| P3 | Dawn `gpu_info.json`, `Limits.cpp`, toggles (0538bada) | A (vendor and architecture, limit tiers), C | All vendors | Per Chromium roll | dawn.googlesource at the DEPS revision | BSD-3-Clause: cached `dawn_0538bada_LICENSE` | **Yes** |
| P4 | PCI ID Repository `pci.ids` (2026.12.19) | A/meta (IDs, die names) | All PCI GPUs; some ambiguities (see the RTX 5070 below) | Daily | GitHub pciutils/pciids at a commit | "GNU General Public License (version 2 or higher) or the 3-clause BSD License" (file header lines 13–14) | **Yes** (as BSD-3) |
| P5 | vulkan.gpuinfo.org, opengl.gpuinfo.org, opengles.gpuinfo.org | A (Vulkan/GL limits, extensions, formats per driver), B priors | Community reports. Report counts in the identity study: 52,702 Vulkan, 17,935 GL, 8,392 GLES | Continuous | Web pages. The about page says "there is no database download available" and asks API users to "please contact me". `api/v3/getprofile.php` exports a single report | **CC BY 4.0** on all three about pages (cached `*.gpuinfo.org_about.html`). Data is CC BY 4.0, but bulk or automated collection needs the operator's (Sascha Willems) agreement. The privacy policy URL tried returned 404 (**unverified**) | **Yes with attribution, after contacting the operator**. Not used for this pilot; the internal list API was deliberately not called |
| P6 | NVIDIA product and compare pages | meta (cores, clocks, memory, TGP, NVENC/NVDEC counts) | NVIDIA consumer cards | At launches | Manual reading | NVIDIA Terms of Service §3.1 allow "personal, non-commercial internal use only"; §3.2(f) forbids "any robot, spider, scraper, crawler, data mining tool" (cached `nvidia_terms_of_service.html`) | **Facts only, hand-transcribed with citation**. No automated collection, no copying of pages. Blocker for any scraper. Legal review recommended |
| P7 | NVIDIA Video Encode/Decode support matrix | E | Per board: NVENC/NVDEC generation, counts, codecs | At launches | Manual (cached `.cache/sources/gpu-identity-options/ext/nv_matrix.html`) | Same NVIDIA site terms | **Facts only, hand-transcribed** |
| P8 | Intel ARK and intel.com | meta (Intel iGPU EU counts, clocks), CPU pairing | Intel | At launches | Manual | Intel Terms of Use §4.1.14 forbids "automated 'bots' … or web scraping technologies" without permission; §4.1.16 forbids data mining; §8.1 limits documents to "informational and non-commercial personal use" (read through the fetcher on 2026-12-20; a raw copy was refused with "Access Denied") | **Facts only, hand-transcribed**. Blocker for automation |
| P9 | Intel media-driver README codec matrix | E (Intel decode/encode per platform) | TGL, ADL, MTL, DG2, BMG, … | Per release | GitHub | MIT with BSD-3 portions (README lines 10–14, cached `.cache/sources/gpu-identity-options/ext/intel_media-driver_master_README.md`) | **Yes** |
| P10 | AMD product pages, VCN tables | meta, E | AMD | At launches | Manual | amd.com terms: **not fetched** (no response in 30 s, as in the R3 pass) | **Unverified: do not use until checked** |
| P11 | Wikipedia "GeForce RTX 50 series" (and sister pages) | meta (SM, TMU, ROP, bandwidth, FP32, fill rates, die) | NVIDIA, AMD, Intel, Apple, Qualcomm | Community, continuous | Web; a dump is available | CC BY-SA 4.0 (Wikipedia's standard licence; the page footer was not separately parsed, so treat as **to confirm**). Secondary source: values are rated lower (§3.3) and cross-checked by computation, for example pixel fill = ROPs × boost | **Yes, attribution and share-alike** for any copied text; facts with citation |
| P12 | TechPowerUp GPU Database | meta | Very broad | Continuous | Web | Not readable: "bot check in progress" (fetch on 2026-12-20; same in the identity study §17) | **Blocked** |
| P13 | Blender Open Data | D priors (Cycles render scores per GPU) | Broad, community | Daily snapshot | Bulk download, JSON Lines | "licensed under the CC0 - Creative Commons Zero license" (download page, cached `blender_opendata_download.html`). The about page returned 403 to the fetcher | **Yes** (D priors only: Cycles is not a browser workload) |
| P14 | Geekbench Browser, 3DMark, PassMark, UserBenchmark | D priors | Broad | Continuous | Web | Geekbench returned 403 in the identity study. Others **not checked** | **Not used; unverified** |
| P15 | Steam Hardware & Software Survey | Prioritisation only | Gaming PCs, monthly | Monthly | Web | "© 2026 Valve Corporation. All rights reserved." No reuse licence (cached `steam_legal.html`) | **Cite aggregate figures in planning only**; do not redistribute the table or ship it in the package |
| P16 | Microsoft Learn (Azure sizes), AWS instance pages | Route planning | Cloud | Continuous | Web | Not checked for reuse (planning citations only) | Planning only |
| P17 | WebGL/WebGPU CTS (`gpuweb/cts` 4bb3570b in pins.json) | C3 quirk discovery | API conformance | Continuous | GitHub | BSD-3-Clause (identity study §15) | **Yes** (Phase 1) |

**Blockers and decisions.**

1. **Vendor sites (NVIDIA, Intel; AMD unknown).** Their terms forbid automated extraction. Policy:
   - spec facts are transcribed by hand into `research/gpu-dataset/public-inputs/*.json`, with one citation per fact and a cached copy of the page;
   - no scraper is written for vendor sites;
   - the owner decides whether to ask the vendors for permission or a data feed.
   - *Facts are not copyrightable in most jurisdictions, but the contractual terms still apply to how they are collected. That is a legal question for the owner; devicelab has not verified it.*
2. **gpuinfo.org.** Before any bulk use, ask the operator for API access and agree an attribution form for the CC BY 4.0 data. Records that use it must carry the attribution (the `attribution` field in the record schema).
3. **The package's own licence.**
   - CC BY 4.0 inputs (gpuinfo) and CC BY-SA 4.0 inputs (Wikipedia text) impose attribution, and share-alike for copied *text*.
   - The dataset should therefore keep facts, not copied text, and list attributions per record.
   - Mixing in share-alike text would force share-alike on the dataset.
4. **pci.ids naming ambiguity.** "GeForce RTX 5070" appears twice: 0x2f04 `GB205` and 0x2c09 `GB203`.
   - Wikipedia gives GB205-300 for the RTX 5070, so 0x2f04 is used and 0x2c09 is kept as an unverified alternate in the record.

---

## 3. Inference rules

### 3.1 Provenance labels

| Label | Meaning | Required evidence (enforced by `gpu-dataset-record.schema.json`) |
|---|---|---|
| `measured` | Read from a capture of this exact card model | `capture` (capture ids, browser and version, OS and version, driver, backend, date, reference flag, agreement) and at least one `probe` source. No `method` |
| `public` | Stated by a public source for this card | At least one `dataset`, `vendor-doc`, `source`, `article` or `spec` source. No `capture` |
| `inferred` | Derived by a named rule from other records and public data | `method` (rule id), `basis` (record#field list), confidence ≤ 0.9, `status: unverified` until validated. No `capture` |

**Additional rules.**

- A record with `recordClass: inferred` must have `label.reference: false` and zero measured fields. The validator also checks this explicitly.
- A field's label never changes in place. A later capture of the card produces a new `measured` value that replaces the inferred one, and the record's version history keeps the old one (plans/03 §2 `version`).

### 3.2 Rules

**Default confidence** is the starting value. §3.4 recalibrates it from hold-out error.

| Rule id | Applies to | Method | Default confidence |
|---|---|---|---|
| `R-ARCH-INHERIT-D3D11CAPS` | WebGL 1/2 parameters, extensions, precision formats, context attributes, renderbuffer sample counts, WebGL 2 texture format table (Windows D3D11) | Copy from the family anchor for the same browser and backend. Basis: on D3D11 these are feature-level constants plus vendor-keyed ANGLE features (identity study §4, §6; WARP vs NVIDIA differ in 4 of 47 parameters only through vendor features) | 0.85 |
| `R-GLREPLAY` (Phase 1) | WebGL caps on Linux GL/Vulkan profiles | Replay the card's gpuinfo GL or Vulkan report through ANGLE's caps code (identity study §12) | 0.9 once the harness is validated |
| `R-ARCH-INHERIT-WEBGPU` | WebGPU features, tiered limits and texture format capabilities | Copy from the anchor. Chromium rounds limits to Dawn tiers (`research/hardware/webgpu-tiers.json`), so cards with similar raw limits share identical values | 0.8 |
| `R-ARCH-INHERIT-WEBGPU-MEMLIMIT` | `maxBufferSize`, `maxStorageBufferBindingSize` | Copy the tier; the raw D3D12 value may depend on VRAM (**unverified**) | 0.65 |
| `R-BROWSER-CONST` | WGSL language features, preferred canvas format | Fixed by the browser build | 0.9 |
| `R-RENDERER-TEMPLATE` | Unmasked renderer and the non-WebGL GL_RENDERER | ANGLE template (`research/hardware/angle-strings.json` `angle-d3d11`) + PCI device id + the pci.ids marketing name. The real DXGI description comes from the driver | 0.75 |
| `R-DRIVER-ANCHOR` | `identity.driverVersion` of inferred cards | The anchor capture's driver version, which every other inferred field already assumes (same driver branch); the inferred non-WebGL renderer string takes ` D3D11-<identity.driverVersion>` as its suffix | 0.8 |
| `R-ARCH-INHERIT` | Adapter info: subgroup sizes, `isFallbackAdapter`, empty device and description | Architecture constant | 0.85 |
| `R-ARCH-INHERIT-NUMERIC` | Layer B: transcendental outputs and per-range error statistics (`.perRange`), special values, filter weights, MSAA sample positions and blend/conversion rounding (`raster.*`) | Same SM generation and driver branch as the anchor. Transfer across dies is the hypothesis Phase 0 tests | 0.7 |
| `R-ARCH-INHERIT-PIXELS` | Reference-scene hashes | Follows layers B and C | 0.6 |
| `R-GPULIST-EVAL` | Workarounds, feature status, Skia backend | Evaluate the pinned Chromium `software_rendering_list.json` and `gpu_driver_bug_list.json` for the anchor and the target with the GpuControlList port (`tools/collectors/gpu-dataset/gpulist-eval.mjs` on `gpu-lists/control-list.mjs`), using the anchor capture's driver vendor and version, OS version, ANGLE backend, GPU count and the architecture's D3D11 feature level. Precondition: the anchor evaluation reproduces the anchor's measured list exactly (it does for the RTX 5070 Ti: entries 17, 206, 256, 426, 497, 506). Measured names the lists don't explain are carried over as a residual. Feature status and Skia backend are copied only when blocklisted features and workaround-driven status changes match the anchor's. D3D11 feature level assumed 12.1 until captures record it. Later: check with the in-process oracle (identity study §5.1b) | 0.9 when both evaluations are settled; 0.6 with open conditional entries; 0.45 if the anchor isn't reproduced |
| `R-PERF-SCALE` | Layer D throughput microbenchmarks | anchor × (target spec ÷ anchor spec), using FP32 TFLOPS for ALU, memory bandwidth for copy, pixel fill rate for fill. Spec figures are `public` fields of the record | 0.45 |
| `R-PERF-HOST-BOUND` | Draw-call overhead, shader compile time | Anchor value unscaled; dominated by the CPU and driver | 0.35 |
| `R-VIDEO-GEN` | WebCodecs support answers | Same NVDEC/NVENC (or VCN, or Intel media) generation as the anchor, from the vendor matrix | 0.8 |
| `R-VIDEO-HOSTDEP` | MediaCapabilities `smooth`/`powerEfficient` | Carried over; these also depend on the perf-history database | 0.5 |
| `R-PUBLIC-DIRECT` (implicit) | Spec facts, PCI ids, Dawn vendor and architecture | Not inference: labelled `public` | 0.9 for vendor, dataset or source; 0.75 for secondary sources |
| `R-XVENDOR-D3D11-FL` | WebGL 1/2 parameters, extensions, precision formats and context attributes (Windows D3D11) of a card whose vendor and architecture have no measured card | Copy from the measured anchor of another vendor only where ANGLE's `d3d11::GenerateCaps` derives the value from the D3D feature level alone (`renderer11_utils.cpp` 1111-1285, identical for feature levels 11_1 to 12_1) and no vendor-keyed ANGLE D3D11 feature of the target changes it (2118-2235). The NVIDIA-only `skipVSConstantRegisterZero` is undone (vertex uniform vectors +1, components +4). Per-format answers (`MAX_SAMPLES`, `SAMPLES`, `SAMPLE_BUFFERS`, renderbuffer sample counts, format table) are left out. Evidence: WARP and NVIDIA differ in 4 of 47 parameters, all explained by those two exceptions (identity study §6). Feature level 11_1 or higher assumed | 0.4 |
| `R-WEBGPU-TIER-INVARIANT` | WebGPU limits of a card whose vendor and architecture have no measured card | Only limits whose value is the same in every non-compat Dawn tier (`research/hardware/webgpu-tiers.json`): Chromium reports tier values only, so any core adapter reports that value. Limits whose value depends on the tier are left out | 0.45 |

**Not inferred.** Native host measurements (nvidia-smi clocks and memory, Vulkan driver info), the anchor's own measurement statistics (`perf.*.distribution`) and anything that needs a capture of the exact card for the reported tier. The latter includes byte-exact pixels for a `hardware`-tier claim (identity study §8).

### 3.3 Confidence model

Confidence is attached per field:

- `score` is in [0, 1];
- `band` is high (≥ 0.8), medium (0.5 to below 0.8) or low (below 0.5). The schema enforces that band and score agree;
- `basis` is a short text.

| Situation | Score |
|---|---|
| Measured, deterministic, at least 3 identical captures on a reference host | 0.95–1.0 |
| Measured, deterministic, on a non-reference host (this pilot) | 0.9 |
| Measured performance on a non-reference host | 0.55 |
| Public: vendor document, source code or curated dataset | 0.9 |
| Public: secondary source (Wikipedia) | 0.75 |
| Public: community dataset (gpuinfo), single report | 0.6; rises with agreeing reports |
| Inferred | The rule default above, capped at 0.9, then replaced by the calibrated value from §3.4 once a hold-out exists for the rule and family |
| Community submissions | Start at 0.3 for raw values. Gain confidence through independent agreement (§5.4) |

**Effect in the product.**

- A profile field whose value is `inferred` is reported in the applied report as `predicted` (identity study §19–§20), never as backed.
- Only measured values on matching hardware, or validated transfers, may carry `exact` or `close`.

### 3.4 Validation: hold-out prediction error

**Method.**

- For every family with at least two measured cards, hold one card out.
- Build its inferred record from the other card or cards plus public data, with exactly the production rules.
- Compare the result field by field with the held-out capture.
- Repeat for every card (leave-one-card-out), and across driver versions where captures exist.

**Metrics.**

| Layer | Metric |
|---|---|
| A, C, E (discrete) | Exact-match rate per rule. For lists (extensions, workarounds), also Jaccard similarity |
| B | Share of identical output hashes per function. ULP statistics for mismatches, from the stored sweeps |
| Render | Share of identical scene hashes. FLIP mean and p99 for mismatches (plans/06 L2) |
| D | Absolute percentage error per microbenchmark; report MAPE and the worst case per rule |

**Calibration.**

- A discrete rule's confidence becomes its observed exact-match rate on hold-outs, using the lower 90% Wilson bound when fewer than 20 cards have been held out.
- A performance rule's confidence is derived from MAPE: 1 − MAPE/0.5, clipped to [0.1, 0.9].
- Rules whose hold-out rate falls below 0.5 are demoted, and their fields are reported `predicted, low`.

**Report.** `research/gpu-dataset/validation/<date>.json` holds, per family × rule: n, exact rate, MAPE and the calibrated confidence.

**Pilot (this pass).** Only one card exists, so cross-card error **cannot be measured yet**. The harness was exercised on the axis available: a record built from the Edge captures predicts the Chrome 158 and Brave 159 captures of the same card.

- 183 of 183 deterministic fields agreed (141 layer A, 23 B, 5 render, 5 C, 3 E and 6 native).
- 4 E fields differed, all HEVC encode (§7).
- The first real hold-out needs a second Blackwell card on Windows. A volunteer RTX 5060 or 5070 is the cheapest option.

### 3.5 What enforces the rules

- **Schema.** `research/schemas/gpu-dataset-record.schema.json` enforces the provenance-specific requirements, the band/score coupling and "inferred records carry no measured field and are never labelled reference".
- **Validator.** `tools/collectors/gpu-dataset/validate.mjs` also checks that every cited capture exists.
- **Negative tests run this pass.** The schema rejected all ten cases tried:
  - an inferred field relabelled measured;
  - an inferred value with confidence 0.95;
  - a measured value without a probe source;
  - a band/score mismatch;
  - an inferred record labelled reference;
  - a public value without a citable source;
  - a capture carrying a machine name;
  - a capture recording `--user-data-dir`;
  - a capture claiming personal data;
  - a community capture without a licence.

---

## 4. Capture kit (probe suite)

### 4.1 Built in this pass: v0.1.0

**Location.** `research/gpu-dataset/capture-kit/`:

| File | Role |
|---|---|
| `probe.html` | Hostable page |
| `kit.js` | Browser part |
| `run-cdp.mjs` | Runner: launches a fresh-profile browser, reads CDP `Browser.getVersion` and `SystemInfo.getInfo`, runs the page, writes the capture and PNGs, and optionally adds the native part |

**What it captures.** Layer tags follow the identity study Part II.

| Layer | Captured (v0.1.0) |
|---|---|
| A | **WebGL 1 and 2:** masked and unmasked strings, version strings, ordered extension list, 50+ parameters (including anisotropy and timer-query bits), precision formats for both stages, context attributes, per-format renderbuffer sample counts (WebGL 2). **WebGPU:** adapter info, features and limits for the default, low-power, high-performance and compatibility adapters; WGSL language features; preferred canvas format |
| B | 10 functions (sin, cos, tan, exp, exp2, log, log2, sqrt, inverseSqrt, atan) over a fixed 65,536-value fp32 corpus. Run in a WebGPU compute shader and in the WebGL 2 vertex stage through transform feedback. Per function: SHA-256 of the raw output bits, bit-exact count against the correctly rounded result, max and mean ULP or max absolute error, denormal handling. **Special-value probe:** FMA contraction, denormal input/output flush, 0/0, 1/3, √2, overflow, min(NaN, 1). **Texture filter weights:** 257 sub-texel positions on an r8unorm texture |
| render | Kit-v0 versions of the manifest scenes `webgl-triangles-msaa`, `webgl-precision`, `webgl-texture-filtering`, `webgpu-basic`, `canvas2d-paths`: RGBA SHA-256 plus PNG |
| C | From CDP: driver-bug workarounds, feature status, GL implementation parts, Skia backend, the non-WebGL ANGLE renderer string (with driver version), GPU device list (vendor and device id, subsystem id, driver version) |
| D | WebGPU dependent-FMA throughput (timestamp-query and wall clock); WebGPU buffer-copy bandwidth; WebGL blended fill rate; WebGL draw-call overhead; WebGL compile + link + first-draw time; timer resolution; `crossOriginIsolated` |
| E | MediaCapabilities `decodingInfo` (7 codec profiles × 1080p30 and 2160p60) and `encodingInfo` (webrtc ×5, record ×3); WebCodecs `isConfigSupported` for decoder and encoder × prefer-hardware/prefer-software × 4 codecs; CDP video decode and encode profile lists |
| native (optional) | `nvidia-smi` (name, driver, memory, max clocks, PCIe, power limit) and `vulkaninfo --summary` (API, driver, conformance), with UUIDs and LUIDs excluded |

**Output.** One JSON document per run, validated by `research/schemas/gpu-dataset-capture.schema.json`:

- metadata objects are closed (no extra properties), so anything outside the allow-list fails validation;
- PNGs sit in a folder named after the capture id.

**Run time (measured).** 2.15–2.32 s in-page for Edge, Chrome and Brave on the RTX 5070 Ti (`totalMs` in the captures). The whole run with browser launch and the native part is about 8 s.

**Known v0.1.0 limits, fixed in v0.2.**

- ULP is misleading for tan near 0 (driver results for tiny arguments) and for log near 1. v0.2 reports per-range statistics with the spec's absolute-error domains instead (Vulkan SPIR-V environment appendix and D3D11 spec tolerances, identity study §13).
- The `webgl-texture-filtering` scene interpolates its fake perspective per triangle, so the two triangles differ visibly. It is deterministic but not the intended receding plane; use a true perspective w.
- `perf` uses the 100 µs coarsened timer (no cross-origin isolation on `file://`). v0.2 serves the kit over HTTPS with COOP/COEP for 5 µs resolution, and records quantised timestamp-query.
- Five scenes only. v0.2 renders all `webgl-*`, `webgpu-*`, `canvas2d-*`, `color-*` and `compositing-*` scenes of the manifest.

### 4.1a Kit v0.2.0 (written 2026-12-25, not yet run in a browser)

- Per-range numerics against the Vulkan and D3D11 tolerances; true-perspective texture-filtering scene; new scenes (image filters, gradients, blend modes, P3, MSAA variants, a second WebGPU scene); WebGPU and WebGL 2 texture format tables; MSAA sample-position and blend-rounding probes; warm-up plus at least 10 samples per benchmark with median and 95% CI; `serve.mjs` serves the kit on 127.0.0.1 with COOP/COEP for high-resolution timers (`run-cdp.mjs --serve`, `--mode quick|perf`).
- Records from 0.2.0 captures use separate keys where definitions changed: `numerics.*.perRange`, `render.<scene>.<variantId>` (kit-v0 implementations keep `render.<scene>`), and `perf.*` plus `perf.*.distribution` (0.2.0 and 0.1.0 perf are never mixed).

### 4.2 Target design: v1.0 for Phase 0 exit

| Part | Adds over v0.1.0 | Layers | Budget |
|---|---|---|---|
| Browser, quick (hosted page and runner) | Everything above, plus: per-format texture support (WebGL `texImage2D` probes, WebGPU format capabilities); MSAA sample-position probe (reading coverage of sub-pixel triangles); blend rounding (unorm8 and sRGB ramps); derivative coarse/fine probe; rasterisation top-left rule probe; 16 manifest scenes; WebCodecs decode of a short conformance clip, with a decoded-frame hash | A, B, render, E | ≤ 30 s |
| Browser, sweep (opt-in) | Exhaustive 2^32 unary sweeps for each transcendental in WebGPU compute, stored as model fits plus a per-range error histogram (identity study §13: about 16 GB raw per function, so only summaries are uploaded); WebGL/WebGPU CTS subset results | B, C3 | 10–30 min |
| Browser, perf (opt-in) | Microbenchmark set with warm-up, 10 repetitions and confidence intervals, under `crossOriginIsolated`, timestamp-query where available. Records whether the host is idle (`requestIdleCallback` load estimate) | D | 2–3 min |
| Runner (CDP) | `SystemInfo.getInfo` (layer C and decode/encode profiles); browser version and revision; the in-process oracle run (`--in-process-gpu` with the card's ids) to cross-check decisions | C, E | + 20 s |
| Native helper (signed, opt-in) | D3D11 feature level and `CheckFormatSupport` table; D3D12 `CheckFeatureSupport` options for Dawn; DXGI adapter description; `vulkaninfo --json` minus identifiers; Metal family on macOS; driver date | A (D3D replay inputs, identity study §12) | ≤ 1 min |

**Reference procedure** (for `label.reference: true`):

- pinned browser versions (research/pins.json);
- idle host, display connected (not headless), fixed resolution and scale;
- vendor clock lock where supported (`nvidia-smi --lock-gpu-clocks`);
- three repetitions;
- capture-kit build signed by the release key.

---

## 5. Community submission design

### 5.1 Consent and opt-in flow (no personal identifiers)

1. The contributor opens the hosted kit page.
   - Nothing runs until they press **Start**.
   - The page explains, in plain words, what is measured, what is uploaded, the data licence, and that the result is published as part of an open dataset.
2. The capture runs locally. The full result is then **shown to the contributor**:
   - a summary;
   - the raw JSON;
   - the scene images.
3. A separate **Submit** step needs an explicit tick box:
   - "I agree to publish this measurement under <licence> and confirm it comes from a device I may test";
   - plus the consent-text version.
   - Declining discards everything. Nothing is stored before Submit.
4. Contributors need no account.
   - An optional contributor key (a random keypair generated in the browser and stored locally) lets them link their own submissions for reputation.
   - It is pseudonymous and holds no email or name.
5. **Withdrawal.** Each submission returns a random deletion token. Records that are only *submitted* are deleted on request. Published aggregates that included the value are recomputed at the next release.

**Not collected:**

- names, emails, account ids, IP addresses (the ingestion service must not log them; transport-level logs are rotated within 24 h *(owner decision)*);
- cookies, storage, history or other origins' data;
- precise timestamps (date only);
- the user-agent string beyond browser name and version;
- OS build beyond major and minor version;
- device serials, UUIDs or LUIDs;
- screen contents: only the kit's own synthetic scenes are rendered.

**Privacy note.**

- A full GPU capture is a high-entropy description of a device.
- Raw per-submission captures are therefore **not published individually**. The dataset publishes per-card consensus values and distributions.
- Raw submissions are kept for audit for a limited time *(owner decision, for example 12 months)* and then reduced to aggregates.

### 5.2 Data licence for contributions

| Option | Effect |
|---|---|
| **CC0-1.0** | Maximum reuse, no attribution burden for package users. Contributors waive rights |
| **CDLA-Permissive-2.0** | Permissive and designed for data; no conditions on results; licence text must accompany redistributed data |

- **Decided (owner, 2026-12-25): CDLA-Permissive-2.0.** `gpu-dataset-capture.schema.json` requires it in `consent.licence` for community submissions.
- Not recommended: CC BY-SA, because share-alike would propagate into the package.
- Mixed-source records list the attributions of public inputs (for example gpuinfo's CC BY 4.0) in their `attribution` field.

### 5.3 What is and isn't uploaded

| Uploaded (after consent) | Not uploaded |
|---|---|
| Kit version and build hash; browser name and version; OS name and version; GPU vendor and device id (from the unmasked string or WebGPU info); driver version where the browser exposes it | IP address (not logged), account data, cookies, storage, browsing data |
| Layer A dumps; layer B hashes and summaries (sweep summaries if opted in); scene hashes and small PNGs of the synthetic scenes; layer D results with repetition statistics; layer E answers | Raw 2^32 sweep outputs (kept locally; summaries only) |
| Native-helper output if the contributor ran it, allow-listed fields only | Serial numbers, UUIDs, LUIDs, machine or user names, paths, command lines |
| Random submission id, optional pseudonymous contributor key, date | Exact time, time zone, locale, screen size |

### 5.4 Anti-poisoning

1. **Signed capture-kit builds.**
   - Each release is signed (detached signature of `kit.buildSha256`; Sigstore or minisign *(owner decision)*).
   - The page reports its build hash, and the server accepts submissions only from known build hashes.
   - Limit: a modified client can still claim a known hash, so signing proves which code was *offered*, not what *ran*. The checks below carry the weight.
2. **Internal consistency checks** at ingestion. Implemented in `tools/collectors/gpu-dataset/check-capture.mjs` (renderer template, PCI to Dawn architecture, limit tiers, D3D11 caps pattern, numerics clusters, plus schema and duplicate-payload checks; fail rejects, warn holds for review). Workaround-list check: via `gpulist-eval.mjs`; video-answer check: pending.

   | Check | Must agree with |
   |---|---|
   | Unmasked renderer template | Browser and backend (`angle-strings.json`) |
   | PCI device id | Dawn architecture (`gpu_info.json`) |
   | WebGPU limits | Exact Dawn tier values (`webgpu-tiers.json`) |
   | D3D11 WebGL caps | The feature-level pattern |
   | Workaround list | Chromium's lists for the claimed id and driver (`R-GPULIST-EVAL` / oracle) |
   | Video answers | The vendor matrix generation |
   | Numerics hashes | One of the family's known clusters, or flagged as new |

3. **Agreement across independent submissions.**
   - A deterministic value is *corroborated* when at least **3 independent submissions** agree: different contributor keys, at least 2 driver versions or dates, and none from a rate-limited source.
   - Disagreeing values are kept as alternative clusters with counts, never averaged.
4. **Outlier detection.**
   - Performance values: robust z-score on the median absolute deviation (MAD) within card × browser × backend. Beyond |z| > 3.5 the value is excluded from the distribution but retained for review.
   - Categorical values: minority clusters below 10% after at least 10 submissions are flagged.
   - Submission-level: identical payload hashes from different keys are flagged as replays. So are bursts from one key, and keys whose submissions disagree with owner or rental anchors more than the family's normal rate.
5. **Anchors as ground truth.**
   - Owner, rental and partner captures (consent mode `owner-run`, `rental` or `partner`) outrank community data for the same card, browser, backend and driver.
   - A community cluster that contradicts an anchor is held for review.

### 5.5 Review and promotion

```text
submitted ─▶ quarantined ─▶ corroborated ─▶ reviewed ─▶ accepted (recordClass community-accepted)
   │  schema + build-hash +    │  ≥3 independent     │  human data owner      │  merged into the card's record as
   │  consistency checks       │  agreeing            │  (plans/03 §5 review   │  `measured` with capture metadata
   ▼  fail → rejected (kept    ▼  submissions;        ▼  CLI)                  ▼  and confidence from agreement
      with reason, deletable)     anchor agreement
```

- **Promotion to `measured`.**
  - Only a corroborated and reviewed value becomes a `measured` field. Its `capture.agreement` states "k of n submissions, drivers …".
  - Performance values become distributions (median, IQR, n), never single numbers.
- **Effect on inferred values.** An accepted value replaces the inferred one for that card, and becomes a new hold-out data point for the rule that had predicted it (§3.4). So every accepted submission also measures the inference error.
- **Re-review.** Accepted values are re-reviewed when a driver branch or browser milestone changes (release-watch job).

---

## 6. Roadmap: Phase 0 and the entry into Phase 1

*(estimates; one engineer unless stated)*

| Step | Work | Effort | Cost | Exit evidence |
|---|---|---|---|---|
| 0.1 | **Done this pass:** schemas, kit v0.1.0, pilot captures and records, inference rules, validator | — | $0 | `research/gpu-dataset/*`, validator green |
| 0.2 | Kit v0.2: fixes in §4.1, HTTPS hosting with COOP/COEP, 16 scenes, per-range numerics, format and sample-position probes | 1.5 weeks | $0 | 3 identical runs per browser on the dev host |
| 0.3 | Native helper v0 (Windows: DXGI, D3D11 feature level and formats, D3D12 options) and the in-process oracle in the runner | 1 week | $0 | Helper output validates; oracle decisions = `SystemInfo` decisions on the dev host |
| 0.4 | **Approved 2026-12-25; after the Chromium build.** Reference procedure on the dev host (clock lock, headed, idle) and re-capture of the 5070 Ti anchor as `measured-reference` *(if the owner accepts the dev host as a reference host)* | 2 days | $0 | Perf spread below 3% across 3 runs |
| 0.5 | **Deferred until the package is ready (owner, 2026-12-25); add a laptop RTX 3070.** P1 anchors via rentals and VMs: Ada (g6 + RunPod 4090), Ampere (g5 + RunPod 3090), Turing (g4dn). Linux captures add Vulkan/GL backends | 1 week | about $40–80 | 3 families with Windows datacenter-sibling and Linux consumer captures |
| 0.6 | **Dropped (owner, 2026-12-25): partners and community instead.** Owned validation set: buy an Intel Xe-LP laptop, RX 7600, RTX 4060 and UHD 620 laptop (used); capture each | 1 week (+ procurement) | about $800 | 4 consumer anchors on Windows |
| 0.7 | First hold-out report: RTX 4060 (owned) vs inferred from the Ada datacenter sibling plus public data; Blackwell volunteer card vs 5070 Ti; rule calibration | 1 week | $0–15 | `validation/<date>.json` with per-rule exact rate and MAPE |
| 0.8 | Public-data collectors: Dawn and Chromium list evaluators per milestone; gpuinfo after operator agreement; Blender Open Data snapshot (D priors); hand-transcription workflow for vendor facts | 1 week | $0 | Collectors byte-identical on re-run |
| 0.9 | Community design sign-off: licence, retention, signing, ingestion service design (no build yet) | 2 days + owner time | $0 | Decisions recorded |
| **Phase 0 total** | | **about 5–7 weeks** | **about $850–900** (rentals $60–120, hardware about $800) | |
| 1.0 (entry into Phase 1) | Layer-A replay harness (ANGLE `GenerateCaps` and Dawn adapter with mock devices fed by native-helper captures); tier-1 overlay values and tier-2 devicelab-build hooks read the dataset; partner pilot of community submissions (5–10 partners); Linux `R-GLREPLAY` from gpuinfo | Phase 1 is 2–3 months per the identity study §21.1 | | |

**Phase 0 exit criteria.**

- Anchors exist for every P0 and P1 family.
- At least one cross-card hold-out per covered vendor.
- Calibrated confidences for every rule with at least 3 hold-outs.
- Kit v1.0 signed.
- Licence and retention decided.

---

## 7. Pilot results (RTX 5070 Ti, non-reference)

**Host and browsers.**

- Host `dev-win11-local`: Windows 11 10.0.26300 x64, i9-12900KF.
- GPU: RTX 5070 Ti, PCI 10de:2c05, subsystem 0x89f41043, rev 0xa1. Driver 32.0.16.2147 (NVIDIA 621.47), Vulkan 1.4.357, conformance 1.4.3.3.
- Browsers, all headless with a fresh profile and default switches:
  - Edge 159.0.4402.72, three runs (revision `0d5c2941…`);
  - Chrome **158.0.8127.109**, the installed version, not the pinned 159.0.8154.112;
  - Brave 159.1.101.67 (CDP product `Chrome/159.0.8154.113`).
- ANGLE backend: D3D11 (`(gl=egl-angle,angle=d3d11)`). Skia backend: `GraphiteDawnD3D11`. WebGPU on D3D12 (Dawn default, not readable from the page).

**Determinism.** All 183 deterministic fields (141 layer A, 23 B, 5 render, 5 C, 3 E and 6 native) are identical across the five captures.

**Layer A.**

- Unmasked renderer: `ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti (0x00002C05) Direct3D11 vs_5_0 ps_5_0, D3D11)`.
- WebGL: 33 WebGL 2 and 35 WebGL 1 extensions. `MAX_TEXTURE_SIZE` 16384, `MAX_SAMPLES` 8, `MAX_VERTEX_UNIFORM_VECTORS` 4095 (NVIDIA `skipVSConstantRegisterZero`, as in the identity study §5.1e). Renderbuffer sample counts [8, 4, 2, 1] for every colour and depth format; none for RGBA8UI.
- WebGPU adapter: `nvidia`/`blackwell`, subgroups 32/32.
- WebGPU features: **22** with a default launch. The identity study counted 25 with `--enable-unsafe-webgpu`.
- WebGPU limits: `maxBufferSize` 2147483648, `maxStorageBufferBindingSize` 2147483644. These are tier values.
- WGSL: 13 language features. Preferred canvas format `bgra8unorm`. A compatibility adapter is available.

**Layer B.**

- **Agreement across APIs.** WebGPU (Tint) and WebGL (ANGLE, vertex stage) produce **bit-identical** outputs for 9 of 10 functions.
- **atan differs.**

  | API | Bit-exact | Max error |
  |---|---|---|
  | WebGPU | 61,616 of 65,489 | 1 ULP |
  | WebGL | 9,194 of 65,489 | 2,248 ULP |

  The hypothesis that Tint lowers `atan` differently from ANGLE's HLSL path is **unverified**.
- **FMA.** WebGL contracts `a*b+c` into an FMA (result 2^-24). WebGPU does not (result 0).
- **Rounding and denormals.** Both APIs flush denormal inputs and outputs, and division and sqrt are correctly rounded on the probe values.
- **Filter weights:** 257 distinct values in exact 1/256 steps, which is 8-bit sub-texel precision (the D3D11 minimum, identity study §13).
- **sin/cos:** max absolute error 3.2e-7 and 3.8e-7 in [-π, π]. **exp2:** max 2 ULP. **sqrt and inverseSqrt:** max 1 ULP.

**Render.** All five scene hashes are stable across browsers and runs.

**Layer C.**

- 7 workarounds: `disable_d3d11_vp9_ksvc_decoding`, `disable_graphite_d3d11_delay_flush`, two `disabled_extension_GL_KHR_blend_equation_advanced*`, `enable_webgl_timer_query_extensions`, `exit_on_context_lost`, `use_g22_topleft_color_space_for_yuv_vp`.
- `skia_graphite: enabled_on`, `webnn: disabled_off`.

**Layer D** (median of 3 Edge runs; not reference numbers).

| Microbenchmark | Median | Comparison |
|---|---|---|
| Dependent-chain FMA | 9.73 TFLOP/s | Latency-bound by design; the spec FP32 peak is 43.9 |
| Copy bandwidth | 638 GB/s | 71% of the 896 GB/s spec |
| Blended fill | 246.8 Gpix/s | Spec 235.4 at reference boost; the card's max graphics clock is 3,090 MHz, above the 2.45 GHz reference boost |
| Draw-call overhead | 0.14 µs per draw | |
| Compile + link + first draw | 4.8 ms | |

**Layer E.**

- Decode is supported, smooth and power-efficient for H.264, HEVC Main/Main10, VP9 p0/p2 and AV1 8/10-bit at 1080p30 and 2160p60.
- **Edge differs from Chrome and Brave on HEVC encode.**
  - Edge: WebCodecs `hevc:prefer-hardware` false; MediaCapabilities webrtc `video/H265` unsupported.
  - Chrome 158 and Brave 159: both supported.
- `encodingInfo` with `type: 'record'` throws "not a valid enum value of type MediaEncodingType" in all three browsers.
- `SystemInfo.videoDecoding` is an empty list in headless mode.

**Brave.** In this headless, fresh-profile `file://` run, Brave's canvas, WebGL and WebGPU readback hashes equal Edge's and Chrome's. Whether Brave's farbling applies in other conditions is **unverified** (`research/browsers/brave-diff.json`).

**Inferred records.**

| Card | PCI id | Notes |
|---|---|---|
| RTX 5080 | 0x2c02 | |
| RTX 5070 | 0x2f04 | 0x2c09 is kept as an unverified alternate |
| RTX 5060 Ti | 0x2d04 | |

- Each record has 185 inferred and 21 public fields.
- No NVIDIA entry in the Chromium 159 lists names any of these device ids.
- Example scaled performance values (`R-PERF-SCALE`, confidence 0.45):

  | Card | FMA chain | Copy bandwidth | Fill rate |
  |---|---|---|---|
  | RTX 5080 | 12.48 TFLOP/s | 683 GB/s | 307 Gpix/s |
  | RTX 5070 | 6.85 TFLOP/s | 478 GB/s | 211 Gpix/s |
  | RTX 5060 Ti | 5.25 TFLOP/s | 319 GB/s | 130 Gpix/s |

  All are unvalidated until a hold-out exists.

---

## 8. Open questions and decisions for the owner

### 8.1 Decided by the owner (2026-12-25)

| Question | Decision | Effect on this plan |
|---|---|---|
| Contribution licence | **CDLA-Permissive-2.0** | §5.2; the capture schema requires it for community submissions |
| Owned validation set (about $800) | **No purchases.** Rely on partners and community submissions. For now the RTX 5070 Ti 16 GB plus a few other GPUs is enough | §6 step 0.6 dropped. Cross-card hold-outs (§3.4) come from partners and the community; until then inferred values stay uncalibrated, at rule defaults |
| Dev PC as reference host | **Yes.** The RTX 5070 Ti becomes the Blackwell reference anchor | §6 step 0.4 proceeds: re-capture under the reference procedure (§4.2) with Chrome 159 after the Chromium build finishes, then set `recordClass: measured-reference`. The current captures stay `measured-pilot` until then |
| gpuinfo.org operator contact | **Skip for now.** Vulkan/GL limits come from community submissions later | §2 blocker 2 deferred; `R-GLREPLAY` (§3.2) waits |
| Rentals | **Later**, when the package is ready. Add a **laptop RTX 3070** (Ampere, laptop form factor) to the capture list then | §6 step 0.5 deferred; §1.3 Ampere row gains a laptop anchor |
| Report status words (ADR 10) | ADR 10 vocabulary: `status` + `basis` + derived `fidelity`; inferred values show as `predicted` | Code change scheduled across packages |
| Inferred GPU values in shipped profiles | **Allowed, labelled `predicted`**; warn below confidence 0.5 | Rules engine warning; report labels |
| Vendor spec facts | **Hand transcription with citations**; legal review before the public release | §2 blockers 1 and 3 |
| Cross-vendor workarounds | Keep the profile's workarounds **plus a short reviewed list of host-GPU stability workarounds**, shown in the report | graphics planner and patch series |
| Community capture retention | Raw captures kept **12 months**, then aggregates only; individual captures **never published** | §5.1 |
| Signing | **minisign**; release key held by the owner | §5.4 |
| Next after the GPU work | **Community submission service**, then the lite engine spike | §6 |

### 8.2 Still open

1. **Vendor terms.**
   - Accept hand transcription of spec facts with citations, or seek permission or a data feed from NVIDIA, Intel and AMD.
   - Commission a legal review of using facts from sites whose terms forbid commercial use and automation (§2, blockers 1 and 3).
2. **Retention:** how long raw community captures are kept, and whether individual captures are ever published (§5.1 privacy note).
3. **Signing:** Sigstore or minisign, and who holds the release key (§5.4).
4. **Confidence policy:** may values with `inferred` provenance appear in shipped profiles at all, or only behind an opt-in flag? Is a calibrated floor (for example 0.8) needed before a field is used for the tier-1 overlay?
5. **Chrome version on the dev host:** 158 is installed, not the pinned 159. Install Chrome for Testing 159.0.8154.112 for future anchor captures.
6. **Prioritising beyond Steam:** a share source for office and browser populations (iGPUs, Macs, Windows on Arm) that permits reuse is still missing. Decide whether D-002's M1 set alone drives P1.
7. **RTX 5070 PCI id ambiguity** in pci.ids (0x2f04 vs 0x2c09): confirm with a capture from a real card.

---

## 9. Files of this deliverable

| Path | Contents |
|---|---|
| `research/gpu-dataset/phase0-plan.md` | This plan |
| `research/schemas/gpu-dataset-record.schema.json` | Dataset record schema (per-field provenance, confidence, layer, sources, capture metadata) |
| `research/schemas/gpu-dataset-capture.schema.json` | Capture-kit output schema (closed metadata, privacy allow-list, consent and licence) |
| `research/gpu-dataset/capture-kit/{probe.html,kit.js,run-cdp.mjs}` | Capture kit v0.1.0 |
| `research/gpu-dataset/pilot/captures/*.json` (+ PNG folders) | Five pilot captures (non-reference) |
| `research/gpu-dataset/public-inputs/nvidia-blackwell-desktop.json` | Hand-transcribed public facts with citations |
| `research/gpu-dataset/records/nvidia-blackwell-pilot.json` | 1 measured-pilot + 3 inferred records |
| `tools/collectors/gpu-dataset/build-records.mjs`, `validate.mjs` | Record builder (inference rules) and ajv validator |
| `research/gpu-dataset/records/{intel-gen12lp,intel-xe-lpg,amd-rdna3}-inferred.json` | Inferred records (public + cross-vendor inferred, no measurement) for the Iris Xe (Tiger Lake GT2), the Arc Graphics iGPU (Meteor Lake) and the Radeon RX 7600, anchored on the RTX 5070 Ti reference record |
| `tools/collectors/gpu-dataset/build-records-xvendor.mjs` | Builder of those records (`R-BROWSER-CONST`, `R-RENDERER-TEMPLATE`, `R-XVENDOR-D3D11-FL`, `R-WEBGPU-TIER-INVARIANT`); `--check` compares without writing |
| `.cache/sources/gpu-dataset/2026-12-20/` | Downloaded sources: Steam survey and legal pages, gpuinfo about pages, Blender Open Data download page, NVIDIA compare page and terms, Wikipedia RTX 50 page, AWS EC2 Mac and Azure NVads V710 pages, and the Chromium, ANGLE and Dawn LICENSE files |

**Re-run.**

```bash
node research/gpu-dataset/capture-kit/run-cdp.mjs --exe "<browser exe>" --browser edge --native
node tools/collectors/gpu-dataset/build-records.mjs
node tools/collectors/gpu-dataset/build-records-xvendor.mjs
node tools/collectors/gpu-dataset/validate.mjs
```
