# R13 notes: Host and device infrastructure (first pass, 2026-12-20)

## What was done
- Downloaded 69 documentation pages and kernel files into `.cache/sources/r13-docs/2026-12-20/`:
  - kernel docs: uhid, uinput, usbip protocol, ACM, cpufreq, resctrl, cgroup-v2
  - kernel source at v6.12 from git.kernel.org: `drivers/usb/usbip/Kconfig`, `include/uapi/linux/uhid.h`
  - man7: tc-netem, tc-tbf, ip-netns
  - Microsoft Learn: VHF, MFCreateVirtualCamera, sample audio drivers, IDD model, SendInput, synthetic pointer, TSF registration, IME requirements, power settings, powercfg, job objects, Usbser.sys, TESTSIGNING, UIAccess
  - Apple developer JSON: HIDDriverKit, IOUserHIDDevice, DriverKit, SystemExtensions, CMIO camera extension, AudioServerPlugIn sample, CGEvent post, CGPreflightPostEventAccess, InputMethodKit
  - Apple Support: Accessibility permission
  - PipeWire docs: pw-loopback and the pulse modules null-sink, virtual-source, pipe-source
  - Ubuntu noble xrandr man page; IBus API docs; nvidia-smi; ROCm SMI and AMD SMI docs
  - man pages: dnctl, pfctl
  - READMEs at commit hashes: v4l2loopback, usbip-win2, WinDivert, Windows-driver-samples sysvad, DeviceFarmer/stf
  - scheduling prior art: Selenium Grid, Kubernetes, Nomad, AWS Device Farm
- Downloaded 13 Chromium files at 159.0.8154.112 (gitiles `?format=TEXT`) and 5 Gecko files at FIREFOX_162_0_1_RELEASE into `.cache/sources/r13-browser-src/`, to ground `browserSees` in what each browser actually enumerates.
- Queried `@mdn/browser-compat-data` 8.1.14 (local node_modules) for api.HID, api.USB, api.Serial, api.Gamepad, api.Window.getScreenDetails, api.MediaDevices.*, api.NetworkInformation.
- Wrote 36 records, the schema, the brief, `research/infrastructure.md`. Validated all records with ajv (draft 2020-12, common.schema.json added): 36 files, 0 invalid.
- Records were produced by a one-off generator script in the agent scratchpad (not a collector). The JSON files in `research/infrastructure/` are the source of truth; edit them directly on re-runs.

## No collector
R13 has no machine-extractable input: needs come from prose documentation. No collector was written. Re-runs should re-fetch the cited pages and diff by hand, plus re-check the browser source lines at each new pinned tag.

## Key findings
1. MF virtual cameras get "Windows Virtual Camera" appended to their friendly name (Microsoft Learn). The camera label a page sees may therefore not match a real camera part. Possible alternative: an AVStream kernel driver (not researched).
2. Firefox at the pinned tag enumerates Windows cameras through DirectShow only (`device_info_ds.cc`). Whether it sees MF virtual cameras is unknown and is the top Windows PoC question.
3. Chromium WebUSB on Windows opens only WinUSB-bound functions (`usb_service_win.cc`). The device emulator must provide MS OS 2.0 descriptors with compatible ID WINUSB.
4. BCD 8.1.14 lists Web Serial in Firefox from version 151. The parent brief assumed Firefox has no Web Serial, and that is out of date. WebHID and WebUSB are absent in Firefox and Safari. getScreenDetails is absent in Firefox and Safari.
5. Chromium always blocks FIDO usage-page HID collections from WebHID (`hid_blocklist.cc` 39-41).
6. v4l2loopback needs `exclusive_caps=1` for Chrome/WebRTC, and MOK signing under Secure Boot (README).
7. usbip-win2 releases are WHLK-certified or attestation-signed (via the Open Source Codesigning Initiative), so grid hosts need no test-signing for USB/IP. VHF, SysVAD and IDD drivers built by devicelab do need test-signing or attestation signing.
8. Memory bandwidth allocation (resctrl MBA) depends on the `mba` CPU flag. It is likely unavailable on the M1 client-class hosts (unverified). No Windows or macOS equivalent was found.
9. AMD documents rocm-smi as deprecated in favour of amd-smi. No Windows AMD clock-locking CLI was found.
10. WinDivert has no built-in shaper. devicelab must implement delay, loss and rate in user mode, and isolation between concurrent Windows sessions is filter-based only.
11. cgroup `cpu.max` and job-object hard caps throttle in periods. The jitter this adds should be measured by R11 before calibration relies on quotas.

## Assumptions and unverified items (marked `status: unverified` in records)
- Device-node permissions:
  - `/dev/uhid` and `/dev/uinput` are root-only by default
  - hidraw, usb and tty nodes need udev rules for the browser user
  - the browser user needs the dialout group for ttyACM
- Privilege levels: admin needed to install Windows driver packages and IDDs; root needed for cpufreq, resctrl, netns and tc writes.
- Ubuntu 24.04 defaults to Wayland, and xrandr does not control Wayland compositors.
- PipeWire with pipewire-pulse is the default audio stack on Ubuntu 24.04 desktop.
- macOS:
  - the System Extension entitlement name
  - Developer ID or notarization needs
  - IMK install location
  - HAL plug-in signing
- LLMHF_INJECTED is visible to low-level hooks (not to pages).
- Chromium's macOS HID/AVFoundation paths and Firefox's Windows gamepad/serial paths were not source-read. Their `browserSees` entries say so.

## Blocked
- Every proof of concept (R13.1) needs a prepared host:
  - an Ubuntu 24.04 host with root and Secure Boot/MOK control
  - a Windows 11 26100 host with admin and test-signing
  - an RTX 4060 and an RX 7600 for clock locking
  - a CPU with MBA for resctrl
  - a macOS 14 host with an Apple Developer team holding the DriverKit and HID virtual-device entitlements
  - physical devices for the farm
- None was available, and the preamble forbids installing drivers or kernel modules on this dev host. The PoC plan per mechanism is in each record's `poc.plan` and in `research/infrastructure.md` section 8.
- Device farm: no hosted-farm accounts were created (preamble rule).

## Left for the living-track re-runs
- Source-read:
  - Chromium `services/device/hid/hid_service_mac.cc`, `media/capture/video/mac/`, `ui/display/win/screen_win.cc`, `media/audio/win/`
  - Firefox Web Serial enumeration (Linux, Windows), Windows gamepad backend, Linux IME (GTK IM context) and the PipeWire camera portal pref
- Fetch Microsoft's AVStream virtual camera sample docs as the fallback if MF virtual camera labels are unacceptable.
- Re-check usbip-win2 and v4l2loopback READMEs at new commits; cite release tags once devicelab pins versions of them.
- No changes needed to conventions, pins or lib.
