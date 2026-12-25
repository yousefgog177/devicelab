/**
 * `devicelab browsers list`: locally installed browsers (versions read from files; nothing is started), the browser
 * cache's entries, and the pinned versions profiles resolve channel aliases to. Never downloads.
 */
import { BrowserCache, detectInstalledBrowsers, hostPlatform, PINNED } from '@devicelab/full';
import { table } from '../format.js';
import type { Command } from './shared.js';

export const browsersList: Command = {
  name: 'browsers list',
  summary: 'List detected local browsers, the browser cache and the pinned versions (no downloads)',
  usage: 'devicelab browsers list [--json]',
  args: [0, 0],
  options: {},
  async run(ctx) {
    const config = await ctx.config();
    const detect = ctx.deps.detect ?? (() => detectInstalledBrowsers({ os: hostPlatform().os }));
    const installed = await detect();
    const cache = new BrowserCache({ root: config.values.full.browsersPath });
    const cached = await cache.list();
    const pinned = Object.fromEntries(
      Object.entries(PINNED.browsers).map(([name, p]) => {
        const { endpoint: _endpoint, ...versions } = p as unknown as Record<string, string>;
        return [name, versions];
      }),
    );

    if (ctx.flags.json) {
      ctx.json({ installed, cache: { root: cache.root, entries: cached }, pinned });
      return 0;
    }
    const lines: string[] = ['local installs (versions read from files; no browser was started)'];
    lines.push(
      installed.length
        ? table(installed.map((b) => [b.name, b.channel, b.version ?? '?', b.scope ?? '', b.executablePath]))
        : '  none found',
    );
    lines.push(`browser cache (${cache.root})`);
    lines.push(
      cached.length
        ? table(cached.map((m) => [m.browser, m.version, m.platform, m.signature.status, m.installedAt]))
        : '  empty',
    );
    lines.push('pinned versions (channel aliases resolve to these)');
    lines.push(
      table(
        Object.entries(pinned).map(([name, v]) => [
          name,
          Object.entries(v)
            .map(([ch, ver]) => `${ch} ${ver}`)
            .join(' · '),
        ]),
      ),
    );
    ctx.out(lines.join('\n'));
    return 0;
  },
};
