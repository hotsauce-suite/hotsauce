// Which computers get the 3D snow (docs/PLAN-seasonal-touches.md, S10).

/** True when the browser draws 3D in software (SwiftShader, llvmpipe and the like). */
export function softwareGraphics(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(
    gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '',
  ).toLowerCase()
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/.test(name)
}

/**
 * Whether this computer draws 3D on a graphics chip, asked with a throwaway context before
 * three.js is fetched: where 3D would be drawn in software (CI's headless browsers, machines
 * without a graphics chip) the flat version is used and three.js is never downloaded.
 */
export function canDraw3d(): boolean {
  if (typeof window === 'undefined' || typeof window.WebGLRenderingContext === 'undefined')
    return false
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl')
    if (!gl) return false
    const soft = softwareGraphics(gl)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return !soft
  } catch {
    return false
  }
}
