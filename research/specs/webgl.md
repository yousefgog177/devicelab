# WebGL 1 and 2 values that identify the GPU and driver

Track R1 record group `webgl` (review: draft). Machine-readable records: [`webgl.json`](webgl.json). Profile fields: `gpu.ref`, `gpu.backend`, `gpu.powerPreference`.

## Summary

WebGL getParameter(VERSION) has the form 'WebGL 1.0 <vendor-specific>' and SHADING_LANGUAGE_VERSION 'WebGL GLSL ES 1.0 <vendor-specific>'; VENDOR is the company responsible for the WebGL implementation and RENDERER a renderer name, both stable across releases (browsers report masked values). The WEBGL_debug_renderer_info extension adds UNMASKED_VENDOR_WEBGL (0x9245) and UNMASKED_RENDERER_WEBGL (0x9246), which return the underlying driver's VENDOR and RENDERER strings. getShaderPrecisionFormat() returns rangeMin/rangeMax (log2 of the representable range) and precision (bits). All other getParameter values are implementation-dependent GPU and driver limits, harvested per GPU part (R3), not spec-derived.

Sources:
- spec: https://registry.khronos.org/webgl/specs/latest/1.0/#GETPARAMETER (section 5.14.3)
- spec: https://registry.khronos.org/webgl/extensions/WEBGL_debug_renderer_info/

## Members

| API | Type | Exposure | Secure | Value rules | WPT |
|---|---|---|---|---|---|
| [`WEBGL_debug_renderer_info.UNMASKED_RENDERER_WEBGL`](https://registry.khronos.org/webgl/extensions/WEBGL_debug_renderer_info/) | `GLenum` | Window, Worker | no | GLenum; range: {"min":0,"max":4294967295}; constant: 37446; getParameterReturns: RENDERER string of the underlying graphics driver (DOMString); derivedFrom: gpu.ref (unmasked renderer per browser and backend) [spec-rule] | `webgl/` |
| [`WEBGL_debug_renderer_info.UNMASKED_VENDOR_WEBGL`](https://registry.khronos.org/webgl/extensions/WEBGL_debug_renderer_info/) | `GLenum` | Window, Worker | no | GLenum; range: {"min":0,"max":4294967295}; constant: 37445; getParameterReturns: VENDOR string of the underlying graphics driver (DOMString); derivedFrom: gpu.ref (unmasked vendor per browser and backend) [spec-rule] | `webgl/` |
| [`WebGL2RenderingContext.getIndexedParameter()`](https://registry.khronos.org/webgl/specs/latest/2.0/) | `any` | Window, Worker | no | any [idl-only] | `webgl/` |
| [`WebGL2RenderingContext.getInternalformatParameter()`](https://registry.khronos.org/webgl/specs/latest/2.0/) | `any` | Window, Worker | no | any [idl-only] | `webgl/` |
| [`WebGLRenderingContext.drawingBufferColorSpace`](https://registry.khronos.org/webgl/specs/latest/1.0/#DOM-WebGLRenderingContext-drawingBufferColorSpace) | `PredefinedColorSpace` | Window, Worker | no | enum; enum: ["srgb","srgb-linear","display-p3","display-p3-linear"]; enumName: PredefinedColorSpace [idl-enum] | `webgl/` |
| [`WebGLRenderingContext.drawingBufferHeight`](https://registry.khronos.org/webgl/specs/latest/1.0/#DOM-WebGLRenderingContext-drawingBufferHeight) | `GLsizei` | Window, Worker | no | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `webgl/` |
| [`WebGLRenderingContext.drawingBufferWidth`](https://registry.khronos.org/webgl/specs/latest/1.0/#DOM-WebGLRenderingContext-drawingBufferWidth) | `GLsizei` | Window, Worker | no | integer; range: {"min":-2147483648,"max":2147483647} [idl-only] | `webgl/` |
| [`WebGLRenderingContext.getContextAttributes()`](https://registry.khronos.org/webgl/specs/latest/1.0/#WebGLContextAttributes) | `WebGLContextAttributes?` | Window, Worker | no | WebGLContextAttributes or null?; interface: WebGLContextAttributes [spec-rule] | `webgl/` |
| [`WebGLRenderingContext.getExtension()`](https://registry.khronos.org/webgl/specs/latest/1.0/#EXTENSION_QUERIES) | `object?` | Window, Worker | no | object or null?; interface: object [spec-rule] | `webgl/` |
| [`WebGLRenderingContext.getParameter()`](https://registry.khronos.org/webgl/specs/latest/1.0/#GETPARAMETER) | `any` | Window, Worker | no | any; strings: {"VERSION":"WebGL 1.0[ <vendor-specific>] (WebGL 2: WebGL 2.0...)","SHADING_LANGUAGE_VERSION":"WebGL GLSL ES 1.0[ <vendor-specific>] (WebGL 2: WebGL GLSL ES ...; numericParameters: implementation-dependent GPU/driver limits: harvested per GPU part and backend (R3); derivedFrom: gpu.ref, gpu.backend [spec-rule] | `webgl/` |
| [`WebGLRenderingContext.getShaderPrecisionFormat()`](https://registry.khronos.org/webgl/specs/latest/1.0/#WebGLShaderPrecisionFormat) | `WebGLShaderPrecisionFormat?` | Window, Worker | no | WebGLShaderPrecisionFormat or null?; interface: WebGLShaderPrecisionFormat; shaderTypes: ["FRAGMENT_SHADER","VERTEX_SHADER"]; precisionTypes: ["LOW_FLOAT","MEDIUM_FLOAT","HIGH_FLOAT","LOW_INT","MEDIUM_INT","HIGH_INT"]; derivedFrom: gpu.ref, gpu.backend [spec-rule] | `webgl/` |
| [`WebGLRenderingContext.getSupportedExtensions()`](https://registry.khronos.org/webgl/specs/latest/1.0/#EXTENSION_QUERIES) | `sequence<DOMString>?` | Window, Worker | no | array?; items: extension name strings; derivedFrom: gpu.ref, gpu.backend, browser.version [spec-rule] | `webgl/` |
| [`WebGLRenderingContext.isContextLost()`](https://registry.khronos.org/webgl/specs/latest/1.0/) | `boolean` | Window, Worker | no | boolean [idl-only] | `webgl/` |
| [`WebGLShaderPrecisionFormat.precision`](https://registry.khronos.org/webgl/specs/latest/1.0/#DOM-WebGLShaderPrecisionFormat-precision) | `GLint` | Window, Worker | no | integer; range: {"min":-2147483648,"max":2147483647}; meaning: bits of precision [spec-rule] | `webgl/` |
| [`WebGLShaderPrecisionFormat.rangeMax`](https://registry.khronos.org/webgl/specs/latest/1.0/#DOM-WebGLShaderPrecisionFormat-rangeMax) | `GLint` | Window, Worker | no | integer; range: {"min":-2147483648,"max":2147483647}; meaning: log2 of \|maximum representable value\| [spec-rule] | `webgl/` |
| [`WebGLShaderPrecisionFormat.rangeMin`](https://registry.khronos.org/webgl/specs/latest/1.0/#DOM-WebGLShaderPrecisionFormat-rangeMin) | `GLint` | Window, Worker | no | integer; range: {"min":-2147483648,"max":2147483647}; meaning: log2 of \|minimum representable value\| [spec-rule] | `webgl/` |

## Member-level WPT files (filename or text match)

- `WebGLRenderingContext.getExtension()`: `webgl/compressed-tex-sub-image-2d-without-base-image.html`, `webgl/texStorage-format-checks.html`
- `WebGLRenderingContext.getParameter()`: `webgl/copyTexImage2D-unsized-effective-format.html`, `webgl/framebuffer-initial-state.html`, `webgl/getParameter-stencil-masks.html`, `webgl/getParameter-texture-binding-webgl1.html`, `webgl/stencilMaskSeparate-front-and-back.html`, `webgl/texImage2D-source-ignores-unpack-alignment.html`, +2 more
- `WebGLShaderPrecisionFormat.precision`: `webgl/attached-shaders-after-delete.html`, `webgl/getUniformLocation-uniform-block-member.html`
