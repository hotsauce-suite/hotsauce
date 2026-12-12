import path from 'node:path'
import type { Config } from '../config.js'
import { type Embedder, OnnxEmbedder } from './embedder.js'
import { ensureModel, hasModel, modelDir } from './model.js'

export { type Embedder, OnnxEmbedder } from './embedder.js'
export { FakeEmbedder } from './fake.js'
export { ensureModel, hasModel, MODEL, modelDir } from './model.js'
export { EmbedWorker, type MeaningState } from './worker.js'

/**
 * The search model from MODELS_DIR when the image carries it, else from DATA_DIR/models,
 * downloaded there once, when the model first loads.
 */
export function createEmbedder(config: Pick<Config, 'DATA_DIR' | 'MODELS_DIR'>): Embedder {
  const bundled = config.MODELS_DIR ? modelDir(config.MODELS_DIR) : null
  const own = modelDir(path.join(config.DATA_DIR, 'models'))
  let dir = own
  return new OnnxEmbedder(
    () => dir,
    async () => {
      if (bundled && hasModel(bundled)) dir = bundled
      else await ensureModel(own)
    },
  )
}
