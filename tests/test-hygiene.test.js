import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

// A test that makes a temporary directory and forgets to remove it used to
// leave it in the system temp directory for good; one full run leaked several
// hundred. Every directory now goes through `tempDir` in tests/helpers.js,
// which removes whatever is left when the test process ends. These two tests
// are what keeps it that way: the helper is proved to clean up after a process
// that did not, and no test may make a directory any other way.

const testsDir = path.dirname(fileURLToPath(import.meta.url))

test('a temporary directory a test left behind is removed when its process ends', () => {
  const probe = `
    import { tempDir } from ${JSON.stringify(path.join(testsDir, 'helpers.js'))}
    process.stdout.write(tempDir('wb-hygiene-'))
  `
  const dir = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8' })
  assert.match(dir, /wb-hygiene-\w+$/)
  assert.equal(existsSync(dir), false, 'the exit hook removed the directory the probe did not')
})

test('no test makes a temporary directory outside the helper that removes it', () => {
  const files = readdirSync(testsDir).filter((file) => file.endsWith('.js') && file !== 'helpers.js')
  assert.ok(files.length > 10, 'the suite is being scanned')
  for (const file of files) {
    const text = readFileSync(path.join(testsDir, file), 'utf8')
    assert.doesNotMatch(text, /\bmkdtempSync\(|\bmkdtemp\(/, `${file} makes its temporary directories through tempDir()`)
    // This file names the helper to check the others; it makes no directory itself.
    if (file !== 'test-hygiene.test.js' && text.includes('tempDir(')) {
      assert.match(text, /import \{[^}]*\btempDir\b[^}]*\} from '\.\/helpers\.js'/, `${file} imports tempDir from the helpers`)
    }
  }
})
