// Nimi Home can supervise a development project from a packaged Host.
// The production build sets the bundle flag independently of the Host name.
export function zhiyuRendererEntry(argv: readonly string[], production: boolean, builtUrl: string, devUrl?: string) {
  const flag = '--nimi-dev-renderer-url';
  const entries = argv.filter(value => value === flag || value.startsWith(flag + '='));
  if (production) {
    if (entries.length) throw new Error('Development renderer unavailable in the production bundle.');
    return builtUrl;
  }
  if (entries.length > 1 || entries[0] === flag) throw new Error('Expected one development renderer origin.');
  const raw = entries.length ? entries[0].slice(flag.length + 1) : devUrl?.trim();
  if (!raw && !entries.length) return builtUrl;
  const origin = new URL(raw ?? '');
  if (origin.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(origin.hostname)
      || !origin.port || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('Zhiyu requires an exact loopback development origin.');
  }
  return origin.href;
}
