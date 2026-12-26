import { isMainThread } from 'node:worker_threads'

// Blood starts the builder in its own group and holds stdin open. Losing
// the parent, including to SIGKILL, must stop descendants as well.
if (isMainThread) {
  process.stdin.once('end', () => process.kill(-process.pid, 'SIGKILL'))
  process.stdin.resume()
  process.stdin.unref()
}
