// performance and automation: refresh rate, GPU clock locking, automation protocol and agent signing
// (plans/03 §1.14, §1.15 and §6).

import { defineRule } from '../engine.js';
import { engineFamily, isChromiumFamily } from '../util.js';

const EMULATION = 'research/emulation-support.json';

export const refreshMatchesDisplay = defineRule({
  id: 'perf.refresh-matches-display',
  category: 'performance',
  severity: 'error',
  title: "`performance.refreshRate` is the display's refresh rate: rendering opportunities follow the display",
  cites: [
    'https://html.spec.whatwg.org/multipage/webappapis.html#rendering-opportunity',
    'research/specs/processing-models/update-the-rendering.json',
    'research/hardware/display.json',
  ],
  appliesTo: (p) => p.performance?.refreshRate !== undefined && p.display?.refreshRate !== undefined,
  check(p, report) {
    const perf = p.performance?.refreshRate as number;
    const display = p.display?.refreshRate as number;
    if (perf !== display) {
      report.fail(
        ['performance.refreshRate', 'display.refreshRate'],
        `performance.refreshRate is ${perf} Hz, but the display refreshes at ${display} Hz; requestAnimationFrame runs at the display's rate`,
        { fix: { 'performance.refreshRate': display } },
      );
    }
  },
});

/**
 * PCI vendors with a clock-locking tool (research/emulation-support.json `performance.gpuClock`: "nvidia-smi
 * --lock-gpu-clocks; rocm-smi"); the ids are ANGLE's PCI vendor names (src/data/angle.json `pciVendorShort`).
 */
export const CLOCK_LOCK_VENDORS: Readonly<Record<string, string>> = {
  '0x10de': 'NVIDIA (nvidia-smi --lock-gpu-clocks)',
  '0x1002': 'AMD (rocm-smi)',
};

export const gpuLockVendor = defineRule({
  id: 'perf.gpu-lock-vendor',
  category: 'performance',
  severity: 'error',
  title: '`gpuClock: locked` needs a GPU whose vendor has a clock-locking tool (NVIDIA, AMD)',
  cites: [`${EMULATION}#performance.gpuClock`, 'research/hardware/angle-strings.json'],
  appliesTo: (p) => p.performance?.gpuClock === 'locked',
  check(p, report, ctx) {
    const vendor = p.gpu?.pci?.vendor?.toLowerCase();
    const how = ctx.data.platform.emulation.fields['performance.gpuClock']?.[engineFamily(p.browser.name)]?.description;
    if (vendor === undefined) {
      report.fail(
        'performance.gpuClock',
        'gpuClock is "locked", but the profile has no GPU part, so there is no GPU whose clocks could be locked',
        { fix: { 'performance.gpuClock': 'default' } },
      );
    } else if (CLOCK_LOCK_VENDORS[vendor] === undefined) {
      const name = ctx.data.angle.pciVendorShort[vendor] ?? vendor;
      report.fail(
        ['performance.gpuClock', 'gpu.pci.vendor'],
        `gpuClock is "locked", but ${name} GPUs have no clock-locking tool in research${how ? ` (${how})` : ''}`,
        { fix: { 'performance.gpuClock': 'default' } },
      );
    }
  },
});

export const protocolSupported = defineRule({
  id: 'auto.protocol-supported',
  category: 'automation',
  severity: 'error',
  title:
    'The automation protocol drives the browser: `cdp` for Chromium browsers, `safaridriver` for Safari, `bidi` for Chromium browsers and Firefox',
  cites: [
    `${EMULATION}#automation.protocol`,
    'research/emulation/cdp-protocol.json',
    'research/emulation/bidi-support.json',
    'https://w3c.github.io/webdriver-bidi/',
  ],
  appliesTo: (p) => p.automation?.protocol !== undefined && p.automation.protocol !== 'auto',
  check(p, report, ctx) {
    const protocol = p.automation?.protocol as string;
    const family = engineFamily(p.browser.name);
    const path = 'automation.protocol';
    let why: string | undefined;
    if (protocol === 'cdp' && !isChromiumFamily(p)) why = 'CDP is the Chromium DevTools protocol';
    if (protocol === 'safaridriver' && p.browser.name !== 'safari') why = 'safaridriver drives Safari only';
    if (protocol === 'bidi' && family === 'webkit') {
      why =
        ctx.data.platform.emulation.fields['automation.protocol']?.webkit?.note ??
        'WebKit has no WebDriver BiDi at the pinned tag';
    }
    if (why)
      report.fail(path, `${p.browser.name} cannot be driven over ${protocol}: ${why}`, { fix: { [path]: 'auto' } });
  },
});

export const signatureAgentHttps = defineRule({
  id: 'auto.signature-agent-https',
  category: 'automation',
  severity: 'error',
  title: '`agentSignature.signatureAgent` is an absolute `https:` URL with a host (Web Bot Auth `Signature-Agent`)',
  cites: [
    'https://www.ietf.org/archive/id/draft-ietf-webbotauth-httpsig-protocol-01.txt',
    'research/automation/facts.json#agent-signing:wba-signature-agent',
  ],
  appliesTo: (p) => p.automation?.agentSignature?.signatureAgent !== undefined,
  check(p, report) {
    const value = p.automation?.agentSignature?.signatureAgent as string;
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    if (url === undefined || url.protocol !== 'https:' || url.hostname === '') {
      report.fail(
        'automation.agentSignature.signatureAgent',
        `"${value}" is not an absolute https: URL; Signature-Agent members are https URI strings that sites fetch the key directory from`,
      );
    }
  },
});

export const performanceRules = [refreshMatchesDisplay, gpuLockVendor];
export const automationRules = [protocolSupported, signatureAgentHttps];
