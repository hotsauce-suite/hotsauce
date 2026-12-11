import { describe, expect, it } from 'vitest'
import { softwareGraphics } from './gpu'

const UNMASKED = 0x9246
function gl(renderer: string, debugInfo = true) {
  return {
    RENDERER: 0x1f01,
    getExtension: (name: string) =>
      debugInfo && name === 'WEBGL_debug_renderer_info'
        ? { UNMASKED_RENDERER_WEBGL: UNMASKED }
        : null,
    getParameter: (p: number) => (p === UNMASKED || !debugInfo ? renderer : 'WebKit WebGL'),
  } as unknown as WebGLRenderingContext
}

describe('which computers get the 3D snow (S10)', () => {
  it('turns software 3D away, so the snow never eats the processor', () => {
    for (const name of [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'Microsoft Basic Render Driver',
    ])
      expect(softwareGraphics(gl(name))).toBe(true)
  })
  it('lets a real graphics chip draw it', () => {
    expect(
      softwareGraphics(gl('ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)')),
    ).toBe(false)
    expect(softwareGraphics(gl('Intel Iris OpenGL Engine', false))).toBe(false)
  })
})
