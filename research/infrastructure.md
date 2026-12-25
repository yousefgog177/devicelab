# Host and device infrastructure (R13, first pass 2026-12-20)

This file summarises the 36 mechanism records in `research/infrastructure/` (schema `research/schemas/infrastructure-mechanism.schema.json`). Each record lists what a host needs, what each browser family is expected to see, the planned infra test, what `devicelab doctor` checks, and the proof-of-concept plan. All records are `review: draft`; every proof of concept is still `needs-probe` (no prepared host was available in this pass). Citations are in each record's `sources`.

## 1. Virtual devices

| Device | Linux | Windows | macOS (M2) |
|---|---|---|---|
| HID, gamepads | `uhid-linux`: `/dev/uhid`, `CONFIG_UHID`; `UHID_CREATE2` carries name, phys, uniq, bus, VID, PID, version, country and the report descriptor | `vhf-windows`: KMDF HID source driver + `Vhf.sys` lower filter (Windows 10+), kernel driver signing | `driverkit-hid-macos`: dext subclassing `IOUserHIDDevice`; entitlements `com.apple.developer.driverkit` and `com.apple.developer.hid.virtual.device`; admin approval |
| USB | `usbip-vhci-linux`: `usbip-core` + `vhci-hcd`, `usbip` tool (Ubuntu `linux-tools-generic`) | `usbip-win2-windows`: UDE client driver + `usbip2_filter`; Windows 10 1903+; WHLK/attestation-signed releases; device must bind WinUSB for WebUSB | none planned |
| Serial | `cdc-acm-usbip-linux`: `cdc_acm` → `/dev/ttyACM*` | `cdc-acm-usbip-windows`: in-box `Usbser.sys` for `USB\Class_02` | none planned |
| Camera | `v4l2loopback-linux`: out-of-tree module (DKMS), signing under Secure Boot, `exclusive_caps=1` for Chrome | `mf-virtual-camera-windows`: `MFCreateVirtualCamera`, Windows 11 build 22000+, custom MF media source | `cmio-camera-extension-macos`: camera system extension (macOS 12.3+), app in `/Applications`, admin approval |
| Mic, speaker | `pipewire-nodes-linux`: `module-null-sink`, `module-pipe-source`/`module-virtual-source`, `pw-loopback`; session user | `sysvad-windows`: SysVAD-derived WaveRT driver, test signing, devcon | `audio-server-plugin-macos`: HAL plug-in in `/Library/Audio/Plug-Ins/HAL`, reboot |
| Display | `xrandr-linux`: RandR 1.5 `--setmonitor`, `--newmode/--addmode` on X11 only | `iddcx-windows`: UMDF indirect display driver | none planned |

### What browsers are expected to see (from source at the pinned tags)
| Mechanism | Chromium 159 | Firefox 162 | Basis |
|---|---|---|---|
| uhid | WebHID (hidraw nodes under a `hid` parent), Gamepad (evdev/joydev/hidraw) | Gamepad (evdev, `ID_INPUT_JOYSTICK`); **no WebHID** | `hid_service_linux.cc`, `udev_gamepad_linux.cc`, `LinuxGamepad.cpp`, BCD `api.HID` |
| Any virtual HID | FIDO usage page collections always blocked from WebHID | n/a | `hid_blocklist.cc` lines 39-41 |
| USB/IP Linux | WebUSB via udev `usb` subsystem devnodes | **no WebUSB** | `usb_service_linux.cc`, BCD `api.USB` |
| USB/IP Windows | WebUSB only for WinUSB-bound functions (or usbccgp children) | **no WebUSB** | `usb_service_win.cc` lines 294, 457-466 |
| CDC-ACM | Web Serial: tty devices whose driver is type `serial` in `/proc/tty/drivers`; Windows `GUID_DEVINTERFACE_COMPORT` | Web Serial listed as shipped in Firefox 151 by BCD 8.1.14; enumeration not source-read | `serial_device_enumerator_{linux,win}.cc`, BCD `api.Serial` |
| v4l2loopback | `/dev/video*` with `V4L2_CAP_VIDEO_CAPTURE` | libwebrtc scans `/dev/video0..63` | `video_capture_device_factory_v4l2.cc`, `device_info_v4l2.cc` |
| MF virtual camera | MF enumeration of `KSCATEGORY_VIDEO_CAMERA`/`SENSOR_CAMERA`; the virtual camera registers under `KSCATEGORY_VIDEO_CAMERA` by default | libwebrtc DirectShow `CLSID_VideoInputDeviceCategory`: **visibility unknown** | `video_capture_device_factory_win.cc`, `device_info_ds.cc` |
| PipeWire | PulseAudio API (served by pipewire-pulse), ALSA fallback | cubeb `pulse`/`pulse-rust` backend | `audio_manager_linux.cc`, `cubeb.c` |
| xrandr | RandR `GetScreenResourcesCurrent` + `GetMonitors` | GDK monitors; **no getScreenDetails** | `x11_display_util.cc`, `ScreenHelperGTK.cpp`, BCD |

Safari has no WebHID, WebUSB or Web Serial (BCD 8.1.14), so on macOS only Gamepad, `getUserMedia` and screen APIs matter for WebKit.

### Findings that change the plan
1. **Windows virtual camera labels.** Microsoft documents that the pipeline appends "Windows Virtual Camera" to every `MFCreateVirtualCamera` friendly name. A profile whose camera label must equal a real camera's label cannot be served by this API as is; the PoC must record the label pages see. If it carries the suffix, the alternative is a kernel AVStream camera driver (not researched in this pass).
2. **Firefox on Windows may not see MF virtual cameras.** Firefox's capture code at FIREFOX_162_0_1_RELEASE enumerates DirectShow video input devices only (`device_info_ds.cc`). Whether MF virtual cameras show up through DirectShow decides if `devices.cameras` works for Firefox on Windows. This is the top PoC question.
3. **WebUSB on Windows needs WinUSB.** Chromium opens only functions bound to `winusb` (or composite children). The device emulator has to send Microsoft OS 2.0 descriptors (compatible ID `WINUSB`) for every WebUSB device it exports to Windows.
4. **Firefox Web Serial.** BCD 8.1.14 lists Web Serial in Firefox from 151, so `devices.serial` applies to Firefox 162 too. Its enumeration path is not source-read yet.
5. **v4l2loopback needs `exclusive_caps=1`** for Chrome/WebRTC to detect it. Under Secure Boot the module needs a MOK-enrolled signature (DKMS).
6. **uhid can match identity fully.** `uhid_create2_req` sets name, phys, uniq (serial), bus, VID, PID, version and country, so the device can match a real controller field for field. Which kernel driver binds (hid-generic or a vendor driver) still changes the evdev mapping the Gamepad API sees.
7. **Wayland.** `xrandr` only controls X11. Ubuntu 24.04 grid sessions must pin Xorg (dummy driver) for `display.screens`, or the mechanism needs a compositor-specific virtual monitor. This is unverified.

## 2. Input injection and input methods

| | Linux | Windows | macOS (M2) |
|---|---|---|---|
| Keyboard, mouse | `uinput-linux` (`/dev/uinput`, `CONFIG_INPUT_UINPUT`) | `sendinput-windows` (UIPI: only into equal or lower integrity; failures are silent) | `cgeventpost-macos` (Accessibility permission in Privacy & Security; `CGPreflightPostEventAccess`) |
| Touch, pen | `uinput-linux` (multi-touch slots, pen tablet) | `synthetic-pointer-windows` (`CreateSyntheticPointerDevice` PT_TOUCH up to `MAX_TOUCH_COUNT` / PT_PEN, Windows 10 1809+) | none (no CGEvent touch path) |
| IME | `ibus-engine-linux` (IBusEngine + component XML) | `tsf-tip-windows` (COM in-proc TIP, `ITfInputProcessorProfiles` + language profiles; IMM32 IMEs blocked; app-container restrictions apply) | `inputmethodkit-macos` |

Pages receive OS-injected events as trusted hardware input. Whether synthetic pointer devices change `navigator.maxTouchPoints` and `(any-pointer: coarse)` like a real digitizer is a PoC question; R12 and R14 consume the answer.

## 3. Performance shaping

| Knob | Linux | Windows | Hardware precondition |
|---|---|---|---|
| CPU clock | `cpufreq-linux`: `scaling_max_freq` (kHz) per policy; intel_pstate bypasses governors but honours the limit | `processor-power-settings-windows`: `PROCTHROTTLEMAX` (%) / `PROCFREQMAX` (MHz), and the `…1` aliases for the second processor class | a cpufreq driver; vendor PPM tuning may override |
| CPU quota, cores, memory | `cgroup-v2-linux`: `cpu.max` (`$MAX $PERIOD`, default `max 100000`), `cpuset.cpus`, `memory.max` | `job-object-windows`: `CpuRate` = percent x 100 with HARD_CAP (Windows 8+), affinity, `JobMemoryLimit` | none |
| GPU clock | `nvidia-smi-clock-lock-linux` (`-lgc`, `-lmc`; Volta+; root), `amd-smi-clock-lock-linux` (`rocm-smi --setperflevel/--setsclk`, deprecated in favour of `amd-smi set --perf-level/--perf-determinism`; sudo) | `nvidia-smi-clock-lock-windows` (same options; whether they work on GeForce under WDDM needs a probe). No AMD Windows CLI found | Volta+ for NVIDIA; ROCm-supported AMD GPU |
| Memory bandwidth | `resctrl-mba-intel-linux`, `resctrl-mba-amd-linux`: `MB:` schemata in percent (or MBps with `mba_MBps`) | none found | CPU flag `mba` (+`rdt_a`); probably absent on the M1 client CPUs |

`cpu.max` and job-object hard caps throttle in scheduling periods, so they add jitter that a genuinely slower CPU would not show. The R11 timing probe should measure this before `cpuThrottle: calibrated` relies on quotas. Whether `navigator.hardwareConcurrency` follows `cpuset`/job affinity is also still to be probed.

## 4. Network shaping
| | Mechanism | Needs | Note |
|---|---|---|---|
| Linux | `netem-netns-linux`: per-session `ip netns` + veth + `tc` netem (delay/jitter/distribution, loss incl. Gilbert-Elliott `gemodel`, duplicate, corrupt, reorder, rate, slot) + `tbf` | iproute2, root/CAP_NET_ADMIN | ingress needs ifb or peer-side shaping |
| Windows | `windivert-windows`: WinDivert 2.2 diverts packets to user mode, and devicelab delays, drops and reinjects them | Administrator; the official signed `WinDivert.sys` | no built-in shaper and no namespace isolation, so sessions are told apart by filter only |
| macOS | `dummynet-pf-macos`: `dnctl` pipes (bw, delay, plr, queue) + `pf` anchors | root | M2 |

Page-visible effect: Chromium's `navigator.connection` (network-quality estimate) and resource timing. Firefox desktop dropped the Network Information API after version 31 (BCD), so in Firefox only timing shows the shaping.

## 5. Host grid and device farm
- `host-grid-any`: the grid places sessions by matching profile requirements against capability labels that each host's `devicelab doctor` publishes from these records. Prior art: Selenium Grid routes sessions by capabilities, Kubernetes uses nodeSelector and node affinity, and Nomad uses constraints on attributes.
- `device-farm-any`: physical devices behind a remote-control layer. Prior art: AWS Device Farm (real phones and tablets, browser remote access, Appium; us-west-2 only) and DeviceFarmer/STF (self-hosted Android, experimental iOS on a Linux USB host). No farm accounts were created.

## 6. Privilege model and signing
| OS | Tiers |
|---|---|
| Linux | **root, once per host:** load modules (`vhci-hcd`, `v4l2loopback`, `uinput`, `uhid`), install udev rules, cpufreq, resctrl, GPU clock lock. **Per session (root or delegated):** netns/tc, cgroup subtree. **Session user:** PipeWire nodes, X11 `xrandr`, IBus engine. **Signing:** Secure Boot hosts need MOK-signed out-of-tree modules (v4l2loopback via DKMS). |
| Windows | **Administrator, once per host:** install drivers (VHF source driver, usbip-win2, SysVAD derivative, IDD), register COM servers (MF media source, TSF TIP), powercfg, nvidia-smi. **Signing:** 64-bit Windows loads only signed kernel-mode code. Test-signed drivers need `bcdedit /set testsigning on` (admin, reboot). Release drivers need attestation/WHQL signing. usbip-win2 releases are already WHLK/attestation-signed. **Per session:** job objects (no admin), WinDivert (admin), SendInput/synthetic pointer (interactive session, UIPI). |
| macOS (M2) | **Apple-granted entitlements:** DriverKit, HID virtual device, System Extension. **User approval:** system extensions approved by an admin in Privacy & Security (or MDM), apps activated from `/Applications`. **Accessibility/PostEvent permission:** CGEventPost (MDM PPPC on grid Macs). **Root:** dnctl/pf, HAL plug-in install. |

## 7. `devicelab doctor`
Each record's `doctor` field says what the host check verifies. Taken together, doctor reports per host:
- kernel modules or drivers loadable or installed
- device-node permissions (`/dev/uhid`, `/dev/uinput`, hidraw/usb/tty udev rules)
- signing state (Secure Boot plus MOK; Windows test-signing matching the driver signature type)
- OS build minimums (22000 for MF virtual camera, 17763 for synthetic pointer, 18362 for usbip-win2)
- session type (X11 vs Wayland)
- PipeWire-pulse presence
- capability flags (`mba`, GPU generation for `-lgc`)
- admin or root availability for the shaping knobs

Profiles that need a missing mechanism fail placement on that host.

## 8. Proof-of-concept plan
Each record's `poc.plan` describes its run. Order for M1:
1. Ubuntu 24.04 host (X11 session): uhid, usbip-vhci, cdc-acm, v4l2loopback, PipeWire, xrandr, uinput, IBus, cpufreq, cgroup, netem.
2. Windows 11 26100 host: usbip-win2 (signed release), cdc-acm, MF virtual camera (label and Firefox visibility first), SendInput, synthetic pointer, job objects, powercfg, WinDivert, nvidia-smi on an RTX 4060.
3. Windows driver work needing test-signing: VHF source driver, SysVAD derivative, IDD.
4. M2: macOS mechanisms. They need an Apple Developer team with DriverKit entitlements.

Each run writes `harvest/<date>/<host>/infra-<mechanism>.json` and updates the record's `poc` with `status: done` and `run`, and its `browserSees` values from `needs-probe` to `true`/`false`.
