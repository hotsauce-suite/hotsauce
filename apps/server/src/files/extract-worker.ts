import { parentPort, workerData } from 'node:worker_threads'
import { type ExtractJob, readInProcess } from './extract.js'

const job = workerData as ExtractJob
void readInProcess(job.file, job.name, job.mime, job.size)
  .then((result) => parentPort?.postMessage(result))
  .catch(() => parentPort?.postMessage({ status: 'failed' }))
