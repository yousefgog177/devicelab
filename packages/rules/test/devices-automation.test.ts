import { describe, expect, it } from 'vitest';
import { bcdCovers } from '../src/util.js';
import { outcome, variant } from './fixtures.js';

describe('bcdCovers (BCD range lists)', () => {
  it('reads open and closed ranges, partial support, flags and prefixes', () => {
    expect(bcdCovers(['38-'], '159')).toBe(true);
    expect(bcdCovers(['43-52'], '51')).toBe(true);
    expect(bcdCovers(['43-52'], '52')).toBe(false);
    expect(bcdCovers(['79- partial'], '159')).toBe(true);
    expect(bcdCovers(['56- flag'], '159')).toBe(false);
    expect(bcdCovers(['21- prefix:webkit'], '159')).toBe(false);
    expect(bcdCovers(['no'], '159')).toBe(false);
    expect(bcdCovers(['26.2-'], '27.3')).toBe(true);
    expect(bcdCovers(['27.3-'], '27.2')).toBe(false);
  });
});

describe('perm.name-known', () => {
  const RULE = 'perm.name-known';
  it('passes registry names and names BCD records (push)', () => {
    const p = variant((d) => {
      d.permissions = { geolocation: 'granted', push: 'denied' };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails an unknown permission name', () => {
    const p = variant((d) => {
      d.permissions = { telepathy: 'granted' };
    });
    expect(outcome(RULE, p).violations[0]?.paths).toEqual(['permissions.telepathy']);
  });
});

describe('perm.api-exists', () => {
  const RULE = 'perm.api-exists';
  it('passes permissions Edge 159 knows', () => {
    const p = variant((d) => {
      d.permissions = { 'window-management': 'granted', 'local-fonts': 'prompt' };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a permission Firefox 162 does not know (clipboard-read: BCD no) and offers to remove it', () => {
    const p = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.permissions = { geolocation: 'granted', 'clipboard-read': 'granted' };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations).toHaveLength(1);
    expect(o.violations[0]?.fix).toEqual({ 'permissions.clipboard-read': null });
  });

  it('switches at the version BCD gives (camera: Firefox 132)', () => {
    const at = (version: string) =>
      outcome(
        RULE,
        variant((d) => {
          d.browser = { name: 'firefox', version };
          d.permissions = { camera: 'granted' };
        }),
      ).status;
    expect(at('131.0')).toBe('failed');
    expect(at('132.0')).toBe('passed');
  });
});

describe('dev.api-exists', () => {
  const RULE = 'dev.api-exists';
  it('passes a camera, a gamepad and a USB device on Edge 159', () => {
    const p = variant((d) => {
      d.devices = { cameras: ['camera/hd'], gamepads: ['gamepad/xbox'], usb: [{ vendorId: '0x1234' }] };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails WebUSB and an accelerometer on Firefox 162, and NFC on desktop Chrome', () => {
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.devices = { usb: [{}], cameras: ['camera/hd'], sensors: { accelerometer: { available: true } } };
    });
    expect(outcome(RULE, firefox).violations.map((v) => v.paths[0])).toEqual([
      'devices.usb',
      'devices.sensors.accelerometer',
    ]);
    const chrome = variant((d) => {
      d.browser = { name: 'chrome', version: '159.0.8154.112' };
      d.devices = { nfc: [{}] };
    });
    expect(outcome(RULE, chrome).status).toBe('failed');
  });

  it('does not apply where BCD has no answer (Android) or no device is attached', () => {
    const android = variant((d) => {
      d.os = { name: 'android', version: '16' };
      d.devices = { nfc: [{}] };
    });
    expect(outcome(RULE, android).status).toBe('not-applicable');
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.devices = { cameras: [] };
        }),
      ).status,
    ).toBe('not-applicable');
  });
});

describe('dev.battery-api', () => {
  const RULE = 'dev.battery-api';
  it('passes a discharging battery on Edge 159', () => {
    const p = variant((d) => {
      d.devices = { battery: { level: 0.5, charging: false, chargingTime: 'Infinity', dischargingTime: 7200 } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a battery on Firefox 162 (getBattery removed in 52)', () => {
    const p = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.devices = { battery: { level: 1 } };
    });
    expect(outcome(RULE, p).violations[0]?.message).toMatch(/43-52/);
  });

  it('fails finite charging times that contradict the charging state, with fixes', () => {
    const p = variant((d) => {
      d.devices = { battery: { charging: false, chargingTime: 100 } };
    });
    expect(outcome(RULE, p).violations[0]?.fix).toEqual({ 'devices.battery.chargingTime': 'Infinity' });
    const q = variant((d) => {
      d.devices = { battery: { charging: true, dischargingTime: 100 } };
    });
    expect(outcome(RULE, q).violations[0]?.fix).toEqual({ 'devices.battery.dischargingTime': 'Infinity' });
  });
});

describe('perf.refresh-matches-display', () => {
  const RULE = 'perf.refresh-matches-display';
  it("passes the display's own rate", () => {
    const p = variant((d) => {
      d.performance = { refreshRate: d.display?.refreshRate as number };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it("fails another rate and fixes it to the display's", () => {
    const p = variant((d) => {
      d.performance = { refreshRate: 30 };
    });
    const o = outcome(RULE, p);
    expect(o.status).toBe('failed');
    expect(o.violations[0]?.fix).toEqual({ 'performance.refreshRate': p.display?.refreshRate });
  });
});

describe('perf.gpu-lock-vendor', () => {
  const RULE = 'perf.gpu-lock-vendor';
  it('passes locked clocks on the NVIDIA part', () => {
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.performance = { gpuClock: 'locked' };
        }),
      ).status,
    ).toBe('passed');
  });

  it('fails locked clocks on an Intel GPU or without a GPU part', () => {
    const intel = variant((d) => {
      d.performance = { gpuClock: 'locked' };
      if (d.gpu) d.gpu.pci = { vendor: '0x8086', device: '0x7d55' };
    });
    const o = outcome(RULE, intel);
    expect(o.violations[0]?.message).toMatch(/Intel GPUs have no clock-locking tool/);
    expect(o.violations[0]?.fix).toEqual({ 'performance.gpuClock': 'default' });
    const none = variant((d) => {
      d.performance = { gpuClock: 'locked' };
      delete d.gpu;
    });
    expect(outcome(RULE, none).status).toBe('failed');
  });
});

describe('auto.protocol-supported', () => {
  const RULE = 'auto.protocol-supported';
  it('passes CDP and BiDi for Edge, BiDi for Firefox, safaridriver for Safari', () => {
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.automation = { protocol: 'cdp' };
        }),
      ).status,
    ).toBe('passed');
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.automation = { protocol: 'bidi' };
        }),
      ).status,
    ).toBe('passed');
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.automation = { protocol: 'bidi' };
    });
    expect(outcome(RULE, firefox).status).toBe('passed');
    const safari = variant((d) => {
      d.browser = { name: 'safari', version: '27.3' };
      d.os = { name: 'macos', version: '26' };
      d.automation = { protocol: 'safaridriver' };
    });
    expect(outcome(RULE, safari).status).toBe('passed');
  });

  it('fails CDP for Firefox, safaridriver for Edge and BiDi for Safari, with auto as the fix', () => {
    const firefox = variant((d) => {
      d.browser = { name: 'firefox', version: '162.0.1' };
      d.automation = { protocol: 'cdp' };
    });
    expect(outcome(RULE, firefox).violations[0]?.fix).toEqual({ 'automation.protocol': 'auto' });
    expect(
      outcome(
        RULE,
        variant((d) => {
          d.automation = { protocol: 'safaridriver' };
        }),
      ).status,
    ).toBe('failed');
    const safari = variant((d) => {
      d.browser = { name: 'safari', version: '27.3' };
      d.os = { name: 'macos', version: '26' };
      d.automation = { protocol: 'bidi' };
    });
    expect(outcome(RULE, safari).violations[0]?.message).toMatch(/WEBDRIVER_BIDI/);
  });
});

describe('auto.signature-agent-https', () => {
  const RULE = 'auto.signature-agent-https';
  it('passes an https key directory URL', () => {
    const p = variant((d) => {
      d.automation = { agentSignature: { signatureAgent: 'https://agent.example/.well-known/keys' } };
    });
    expect(outcome(RULE, p).status).toBe('passed');
  });

  it('fails a value that is not a parseable https URL with a host', () => {
    const p = variant((d) => {
      d.automation = { agentSignature: { signatureAgent: 'https://' } };
    });
    expect(outcome(RULE, p).status).toBe('failed');
  });
});
