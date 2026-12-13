import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, statSync} from 'node:fs'

for (const folder of ['vest-eval', 'lighter-stops']) {
  test(folder + ' ships all manifest entry points without a fixed identity', () => {
    const base = new URL('../' + folder + '/', import.meta.url)
    const manifest = JSON.parse(readFileSync(new URL('manifest.json', base)))
    assert.equal(manifest.manifest_version, 3)
    assert.equal(manifest.key, undefined)
    const files = [manifest.action.default_popup, manifest.background.service_worker,
      ...manifest.content_scripts.flatMap(s => [...(s.js || []), ...(s.css || [])])]
    for (const file of files) assert.ok(statSync(new URL(file, base)).isFile(), file)
  })
}
