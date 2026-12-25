# Canvas 2D readback and text metrics (rasterisation-dependent values)

Track R1 record group `canvas` (review: draft). Machine-readable records: [`canvas.json`](canvas.json). Profile fields: `gpu.ref`, `gpu.backend`, `fonts.ref`, `os.name`.

## Summary

IDL facts only in this pass: types, exposure and secure-context gating come from the spec IDL; value ranges are those of the IDL type. Spec prose rules for these members are left for the living-track pass (see research/notes/R1-notes.md).

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`CanvasRenderingContext2D.getImageData()`](https://html.spec.whatwg.org/multipage/canvas.html#dom-context-2d-getimagedata) | `ImageData` | Window | no | object; interface: ImageData [idl-only] | `html/` `html/canvas/element/manual/draw-element-image/` `html/canvas/element/pixel-manipulation/` +5 |
| [`CanvasRenderingContext2D.measureText()`](https://html.spec.whatwg.org/multipage/canvas.html#dom-context-2d-measuretext) | `TextMetrics` | Window | no | object; interface: TextMetrics [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`HTMLCanvasElement.toBlob()`](https://html.spec.whatwg.org/multipage/canvas.html#dom-canvas-toblob) | `undefined` | Window | no | undefined [idl-only] | `html/dom/` `html/semantics/embedded-content/the-canvas-element/` `imagebitmap-renderingcontext/` |
| [`HTMLCanvasElement.toDataURL()`](https://html.spec.whatwg.org/multipage/canvas.html#dom-canvas-todataurl) | `USVString` | Window | no | string [idl-only] | `html/` `html/canvas/element/wide-gamut-canvas/` `html/canvas/offscreen/wide-gamut-canvas/` +3 |
| [`TextMetrics.actualBoundingBoxAscent`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-actualboundingboxascent) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.actualBoundingBoxDescent`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-actualboundingboxdescent) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.actualBoundingBoxLeft`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-actualboundingboxleft) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.actualBoundingBoxRight`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-actualboundingboxright) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.alphabeticBaseline`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-alphabeticbaseline) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.emHeightAscent`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-emheightascent) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.emHeightDescent`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-emheightdescent) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.fontBoundingBoxAscent`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-fontboundingboxascent) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.fontBoundingBoxDescent`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-fontboundingboxdescent) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.hangingBaseline`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-hangingbaseline) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.ideographicBaseline`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-ideographicbaseline) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` |
| [`TextMetrics.width`](https://html.spec.whatwg.org/multipage/canvas.html#dom-textmetrics-width) | `double` | Window, Worker | no | number [idl-only] | `html/canvas/element/text/` `html/canvas/offscreen/text/` `html/dom/` +1 |

## Member-level WPT files (filename or text match)

- `CanvasRenderingContext2D.getImageData()`: `html/canvas/element/manual/draw-element-image/draw-element-image-get-image-data.tentative.html`, `html/canvas/element/wide-gamut-canvas/2d.color.space.getImageData.convert.html`, `html/canvas/offscreen/wide-gamut-canvas/2d.color.space.getImageData.convert.html`, `html/canvas/offscreen/wide-gamut-canvas/2d.color.space.getImageData.convert.worker.js`, `imagebitmap-renderingcontext/bitmaprenderer-as-imagesource.html`, `imagebitmap-renderingcontext/context-creation-offscreen-with-alpha.html`, +8 more
- `HTMLCanvasElement.toBlob()`: `imagebitmap-renderingcontext/transferFromImageBitmap-exif-orientation.sub.html`
- `HTMLCanvasElement.toDataURL()`: `html/canvas/element/wide-gamut-canvas/2d.color.space.toBlob.toDataURL.jpeg.linear.float.html`, `html/canvas/element/wide-gamut-canvas/2d.color.space.toBlob.toDataURL.png.linear.float.html`, `html/canvas/element/wide-gamut-canvas/2d.color.space.toDataURL.convert.html`, `html/canvas/offscreen/wide-gamut-canvas/2d.color.space.toBlob.toDataURL.jpeg.linear.float.html`, `html/canvas/offscreen/wide-gamut-canvas/2d.color.space.toBlob.toDataURL.png.linear.float.html`, `html/semantics/embedded-content/the-canvas-element/toDataURL.arguments.1.html`, +21 more
- `TextMetrics.width`: `imagebitmap-renderingcontext/bitmaprenderer-as-imagesource.html`, `imagebitmap-renderingcontext/context-creation-offscreen-with-alpha.html`, `imagebitmap-renderingcontext/context-creation-offscreen.html`, `imagebitmap-renderingcontext/context-creation-with-alpha.html`, `imagebitmap-renderingcontext/context-creation.html`, `imagebitmap-renderingcontext/context-preserves-canvas.html`, +9 more
