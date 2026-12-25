// FIRST STATEMENT of the paint worklet realm.
const SEEN = typeof globalThis.__devicelabPreload !== 'undefined';
registerPaint('devicelab-reach', class {
  paint(ctx, size) { ctx.fillStyle = SEEN ? 'rgb(0,255,0)' : 'rgb(255,0,0)'; ctx.fillRect(0, 0, size.width, size.height); }
});
