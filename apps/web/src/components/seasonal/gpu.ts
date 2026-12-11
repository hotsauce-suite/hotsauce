// Which computers get the 3D snow (docs/PLAN-seasonal-touches.md, S10).

/** True when the browser draws 3D in software (SwiftShader, llvmpipe and the like). */
export function softwareGraphics(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(
    gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '',
  ).toLowerCase()
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/.test(name)
}

/** Whether this browser draws 3D at all; a 3D layer still falls back if it can't start one. */
export function canDraw3d(): boolean {
  return typeof window !== 'undefined' && typeof window.WebGLRenderingContext !== 'undefined'
}
