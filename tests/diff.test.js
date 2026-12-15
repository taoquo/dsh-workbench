// The diff parser reads text git produced, so the fixtures below are the shapes
// git actually writes: additions, deletions, renames with and without edits,
// binary notices, missing trailing newlines and quoted names. The last two
// tests run real git in a throwaway directory.

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DIFF_LIMITS,
  buildDiffDocument,
  parseNameStatus,
  parseNumstat,
  parseUnifiedDiff,
} from '../src/application/diff.js'
import { tempDir } from './helpers.js'

const TAB = '\t'

test('the limits are frozen and are the ones the plan names', () => {
  assert.deepEqual(DIFF_LIMITS, {
    maxFileBytes: 2 * 1024 * 1024,
    maxFiles: 2000,
    maxLinesPerFile: 20000,
    maxDocumentBytes: 6 * 1024 * 1024,
  })
  assert.ok(Object.isFrozen(DIFF_LIMITS))
})

test('a new file is all additions and has no old side', () => {
  const [file] = parseUnifiedDiff(String.raw`
diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3e75765
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,3 @@
+one
+two
+three
`)
  assert.deepEqual(file, {
    path: 'new.txt',
    status: 'A',
    additions: 3,
    deletions: 0,
    binary: false,
    contentOmitted: false,
    hunks: [{
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 3,
      lines: [
        { type: 'add', oldNo: null, newNo: 1, text: 'one' },
        { type: 'add', oldNo: null, newNo: 2, text: 'two' },
        { type: 'add', oldNo: null, newNo: 3, text: 'three' },
      ],
    }],
  })
})

test('a modified file keeps both hunks and numbers every line', () => {
  const [file] = parseUnifiedDiff(String.raw`
diff --git a/modify.txt b/modify.txt
index 1111111..2222222 100644
--- a/modify.txt
+++ b/modify.txt
@@ -1,5 +1,5 @@
 line 1
-line 2
+line 2 changed
 line 3
 line 4
 line 5
@@ -15,6 +15,6 @@ function tail()
 line 15
 line 16
 line 17
-line 18
+line 18 changed
 line 19
 line 20
`)
  assert.equal(file.path, 'modify.txt')
  assert.equal(file.status, 'M')
  assert.ok(!('oldPath' in file), 'a modified file has one name')
  assert.equal(file.additions, 2)
  assert.equal(file.deletions, 2)
  assert.deepEqual(file.hunks[0], {
    oldStart: 1,
    oldLines: 5,
    newStart: 1,
    newLines: 5,
    lines: [
      { type: 'ctx', oldNo: 1, newNo: 1, text: 'line 1' },
      { type: 'del', oldNo: 2, newNo: null, text: 'line 2' },
      { type: 'add', oldNo: null, newNo: 2, text: 'line 2 changed' },
      { type: 'ctx', oldNo: 3, newNo: 3, text: 'line 3' },
      { type: 'ctx', oldNo: 4, newNo: 4, text: 'line 4' },
      { type: 'ctx', oldNo: 5, newNo: 5, text: 'line 5' },
    ],
  })
  assert.deepEqual(file.hunks[1].lines.map(line => [line.type, line.oldNo, line.newNo, line.text]), [
    ['ctx', 15, 15, 'line 15'],
    ['ctx', 16, 16, 'line 16'],
    ['ctx', 17, 17, 'line 17'],
    ['del', 18, null, 'line 18'],
    ['add', null, 18, 'line 18 changed'],
    ['ctx', 19, 19, 'line 19'],
    ['ctx', 20, 20, 'line 20'],
  ])
  assert.equal(file.hunks[1].oldStart, 15)
  assert.equal(file.hunks[1].newLines, 6)
})

test('a deleted file is all deletions and a hunk header may omit its counts', () => {
  const [file] = parseUnifiedDiff(String.raw`
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 8baef1b..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-only line
`)
  assert.deepEqual(file, {
    path: 'gone.txt',
    status: 'D',
    additions: 0,
    deletions: 1,
    binary: false,
    contentOmitted: false,
    hunks: [{
      oldStart: 1,
      oldLines: 1,
      newStart: 0,
      newLines: 0,
      lines: [{ type: 'del', oldNo: 1, newNo: null, text: 'only line' }],
    }],
  })
})

test('a rename with edits carries both names and its hunk', () => {
  // git appends a tab to the `---` / `+++` lines of a name with a space.
  const [file] = parseUnifiedDiff(String.raw`
diff --git a/old name.txt b/new name.txt
similarity index 87%
rename from old name.txt
rename to new name.txt
index 1234567..89abcde 100644
--- a/old name.txt${TAB}
+++ b/new name.txt${TAB}
@@ -1,3 +1,3 @@
 alpha
-beta
+BETA
 gamma
`)
  assert.equal(file.path, 'new name.txt')
  assert.equal(file.oldPath, 'old name.txt')
  assert.equal(file.status, 'R')
  assert.equal(file.additions, 1)
  assert.equal(file.deletions, 1)
  assert.deepEqual(file.hunks[0].lines.map(line => [line.type, line.oldNo, line.newNo, line.text]), [
    ['ctx', 1, 1, 'alpha'],
    ['del', 2, null, 'beta'],
    ['add', null, 2, 'BETA'],
    ['ctx', 3, 3, 'gamma'],
  ])
})

test('a rename without edits has no hunks and no counts', () => {
  const [file] = parseUnifiedDiff(String.raw`
diff --git a/old.txt b/new.txt
similarity index 100%
rename from old.txt
rename to new.txt
`)
  assert.deepEqual(file, {
    path: 'new.txt',
    oldPath: 'old.txt',
    status: 'R',
    additions: 0,
    deletions: 0,
    binary: false,
    contentOmitted: false,
    hunks: [],
  })
})

test('a binary file is listed without content in both spellings', () => {
  const files = parseUnifiedDiff(String.raw`
diff --git a/logo.png b/logo.png
index 1234567..89abcde 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/icon.png b/icon.png
new file mode 100644
index 0000000..fedcba9
GIT binary patch
literal 12
zcmZ?wbhEHb
literal 0
HcmV?d00001

diff --git a/old.bin b/old.bin
deleted file mode 100644
index 1234567..0000000
Binary files a/old.bin and /dev/null differ
`)
  assert.deepEqual(files.map(file => [file.path, file.status, file.binary, file.additions, file.deletions, file.hunks.length]), [
    ['logo.png', 'M', true, 0, 0, 0],
    ['icon.png', 'A', true, 0, 0, 0],
    ['old.bin', 'D', true, 0, 0, 0],
  ])
  assert.ok(files.every(file => file.contentOmitted === false), 'the notice itself is small')
})

test('a missing trailing newline is not a line of its own', () => {
  const [oldLacks, newLacks] = parseUnifiedDiff(String.raw`
diff --git a/old-lacks.txt b/old-lacks.txt
index 1234567..89abcde 100644
--- a/old-lacks.txt
+++ b/old-lacks.txt
@@ -1,2 +1,2 @@
 first
-last
\ No newline at end of file
+last
diff --git a/new-lacks.txt b/new-lacks.txt
index 1234567..89abcde 100644
--- a/new-lacks.txt
+++ b/new-lacks.txt
@@ -1,2 +1,3 @@
 first
 last
+tail
\ No newline at end of file
`)
  assert.equal(oldLacks.additions, 1)
  assert.equal(oldLacks.deletions, 1)
  assert.deepEqual(oldLacks.hunks[0].lines, [
    { type: 'ctx', oldNo: 1, newNo: 1, text: 'first' },
    { type: 'del', oldNo: 2, newNo: null, text: 'last' },
    { type: 'add', oldNo: null, newNo: 2, text: 'last' },
  ])
  assert.deepEqual(newLacks.hunks, [{
    oldStart: 1,
    oldLines: 2,
    newStart: 1,
    newLines: 3,
    lines: [
      { type: 'ctx', oldNo: 1, newNo: 1, text: 'first' },
      { type: 'ctx', oldNo: 2, newNo: 2, text: 'last' },
      { type: 'add', oldNo: null, newNo: 3, text: 'tail' },
    ],
  }])
})

test('a quoted name is unquoted, escapes and all', () => {
  const [spaced, chinese] = parseUnifiedDiff(String.raw`
diff --git "a/pa th\tx.txt" "b/pa th\tx.txt"
index 1234567..89abcde 100644
--- "a/pa th\tx.txt"
+++ "b/pa th\tx.txt"
@@ -1 +1 @@
-old
+new
diff --git "a/\344\270\255\346\226\207.txt" "b/\344\270\255\346\226\207.txt"
index 1234567..89abcde 100644
--- "a/\344\270\255\346\226\207.txt"
+++ "b/\344\270\255\346\226\207.txt"
@@ -1 +1 @@
-x
+y
`)
  assert.equal(spaced.path, `pa th${TAB}x.txt`)
  assert.equal(spaced.status, 'M')
  assert.ok(!('oldPath' in spaced))
  assert.deepEqual(spaced.hunks[0].lines, [
    { type: 'del', oldNo: 1, newNo: null, text: 'old' },
    { type: 'add', oldNo: null, newNo: 1, text: 'new' },
  ])
  assert.equal(chinese.path, '中文.txt')
})

test('several files in one patch keep their order and their own counts', () => {
  const files = parseUnifiedDiff(String.raw`
diff --git a/a.txt b/a.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/a.txt
@@ -0,0 +1 @@
+added
diff --git a/b.txt b/b.txt
index 2222222..3333333 100644
--- a/b.txt
+++ b/b.txt
@@ -1 +1 @@
-before
+after
diff --git a/c.txt b/c.txt
deleted file mode 100644
index 4444444..0000000
--- a/c.txt
+++ /dev/null
@@ -1 +0,0 @@
-removed
`)
  assert.deepEqual(files.map(file => [file.path, file.status, file.additions, file.deletions]), [
    ['a.txt', 'A', 1, 0],
    ['b.txt', 'M', 1, 1],
    ['c.txt', 'D', 0, 1],
  ])
})

test('a deleted line that looks like a file header stays in its hunk', () => {
  const [file] = parseUnifiedDiff(String.raw`
diff --git a/notes.txt b/notes.txt
index 1111111..2222222 100644
--- a/notes.txt
+++ b/notes.txt
@@ -1,2 +1,2 @@
 keep
--- a/notes.txt
+++ b/notes.txt
`)
  assert.equal(file.path, 'notes.txt')
  assert.deepEqual(file.hunks[0].lines, [
    { type: 'ctx', oldNo: 1, newNo: 1, text: 'keep' },
    { type: 'del', oldNo: 2, newNo: null, text: '-- a/notes.txt' },
    { type: 'add', oldNo: null, newNo: 2, text: '++ b/notes.txt' },
  ])
})

test('an empty patch has no files, and neither does text that is not a patch', () => {
  assert.deepEqual(parseUnifiedDiff(''), [])
  assert.deepEqual(parseUnifiedDiff('\n'), [])
  assert.deepEqual(parseUnifiedDiff('not a diff at all\n'), [])
  assert.deepEqual(parseUnifiedDiff(undefined), [])
  assert.deepEqual(parseUnifiedDiff(null), [])
})

test('a malformed hunk header is skipped and the next hunk is still read', () => {
  const [file] = parseUnifiedDiff(String.raw`
From 1234567890 Mon Sep 17 00:00:00 2001
diff --git a/broken.txt b/broken.txt
index 1234567..89abcde 100644
--- a/broken.txt
+++ b/broken.txt
@@ -1,x +1,2 @@
 keep
+added
@@ -5 +5,2 @@
 five
+six
`)
  assert.equal(file.path, 'broken.txt')
  assert.equal(file.status, 'M')
  assert.equal(file.hunks.length, 1)
  assert.equal(file.additions, 1)
  assert.equal(file.deletions, 0)
  assert.deepEqual(file.hunks[0].lines, [
    { type: 'ctx', oldNo: 5, newNo: 5, text: 'five' },
    { type: 'add', oldNo: null, newNo: 6, text: 'six' },
  ])
})

test('a section past the byte ceiling keeps its counts and drops its lines', () => {
  const patch = String.raw`
diff --git a/big.txt b/big.txt
index 1111111..2222222 100644
--- a/big.txt
+++ b/big.txt
@@ -1,2 +1,3 @@
 keep
-old
+new
+extra
diff --git a/small.txt b/small.txt
index 3333333..4444444 100644
--- a/small.txt
+++ b/small.txt
@@ -1 +1 @@
-a
+b
`
  const big = patch.slice(patch.indexOf('diff --git a/big.txt'), patch.indexOf('diff --git a/small.txt'))
  const bytes = Buffer.byteLength(big, 'utf8')

  const [kept] = parseUnifiedDiff(patch, { maxFileBytes: bytes })
  assert.equal(kept.contentOmitted, false, 'a section exactly at the ceiling is kept')
  assert.equal(kept.hunks[0].lines.length, 4)

  const [omitted, small] = parseUnifiedDiff(patch, { maxFileBytes: bytes - 1 })
  assert.equal(omitted.path, 'big.txt')
  assert.equal(omitted.status, 'M')
  assert.equal(omitted.contentOmitted, true)
  assert.deepEqual(omitted.hunks, [])
  assert.deepEqual([omitted.additions, omitted.deletions], [2, 1])
  assert.equal(small.path, 'small.txt')
  assert.equal(small.contentOmitted, false, 'the ceiling is per file')
  assert.equal(small.hunks.length, 1)
})

test('a file with more body lines than the ceiling drops all of its hunks', () => {
  const patch = String.raw`
diff --git a/long.txt b/long.txt
index 1111111..2222222 100644
--- a/long.txt
+++ b/long.txt
@@ -1,3 +1,3 @@
 one
-two
+TWO
 three
@@ -10,2 +10,2 @@
 ten
-eleven
+ELEVEN
`
  const [kept] = parseUnifiedDiff(patch, { maxLinesPerFile: 7 })
  assert.equal(kept.contentOmitted, false)
  assert.equal(kept.hunks.length, 2)

  const [omitted] = parseUnifiedDiff(patch, { maxLinesPerFile: 6 })
  assert.equal(omitted.contentOmitted, true, 'the second hunk puts the file over the ceiling')
  assert.deepEqual(omitted.hunks, [])
  assert.deepEqual([omitted.additions, omitted.deletions], [2, 2])
})

test('parsing is deterministic and leaves the caller options alone', () => {
  const patch = String.raw`
diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-a
+b
`
  const options = { maxFileBytes: 4096, maxLinesPerFile: 10 }
  assert.deepEqual(parseUnifiedDiff(patch, options), parseUnifiedDiff(patch, options))
  assert.deepEqual(options, { maxFileBytes: 4096, maxLinesPerFile: 10 })
})

test('parseNameStatus reads -z rows, renames and names with spaces', () => {
  const rows = parseNameStatus('M\x00src/a.js\x00R100\x00old name.txt\x00new name.txt\x00A\x00with space.txt\x00D\x00gone.txt\x00')
  assert.deepEqual(rows, [
    { status: 'M', path: 'src/a.js' },
    { status: 'R', path: 'new name.txt', oldPath: 'old name.txt' },
    { status: 'A', path: 'with space.txt' },
    { status: 'D', path: 'gone.txt' },
  ])
})

test('parseNameStatus keeps the first letter of the status and skips what it cannot read', () => {
  assert.deepEqual(parseNameStatus('R070\x00a.txt\x00b.txt\x00T\x00type.txt\x00'), [
    { status: 'R', path: 'b.txt', oldPath: 'a.txt' },
    { status: 'T', path: 'type.txt' },
  ])
  assert.deepEqual(parseNameStatus('junk\x00M\x00ok.txt\x00M\x00'), [{ status: 'M', path: 'ok.txt' }])
  assert.deepEqual(parseNameStatus(''), [])
  assert.deepEqual(parseNameStatus(undefined), [])
})

test('parseNumstat reads counts, binary rows, renames and names with spaces', () => {
  const rows = parseNumstat('3\t1\tsrc/a.js\x00-\t-\tlogo.png\x001\t1\t\x00old name.txt\x00new name.txt\x005\t0\twith space.txt\x00')
  assert.deepEqual(rows, [
    { additions: 3, deletions: 1, path: 'src/a.js', binary: false },
    { additions: 0, deletions: 0, path: 'logo.png', binary: true },
    { additions: 1, deletions: 1, path: 'new name.txt', oldPath: 'old name.txt', binary: false },
    { additions: 5, deletions: 0, path: 'with space.txt', binary: false },
  ])
})

test('parseNumstat keeps a rename without edits at zero and skips what it cannot read', () => {
  assert.deepEqual(parseNumstat('0\t0\t\x00pure.txt\x00pure-renamed.txt\x00'), [
    { additions: 0, deletions: 0, path: 'pure-renamed.txt', oldPath: 'pure.txt', binary: false },
  ])
  assert.deepEqual(parseNumstat('not a record\x00-\t-\tlogo.png\x00'), [
    { additions: 0, deletions: 0, path: 'logo.png', binary: true },
  ])
  assert.deepEqual(parseNumstat(''), [])
})

test('buildDiffDocument follows nameStatus order and takes counts from numstat', () => {
  const doc = buildDiffDocument({
    base: 'abc123',
    branch: 'workbench/run-1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    patch: String.raw`
diff --git a/added.txt b/added.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/added.txt
@@ -0,0 +1 @@
+one
diff --git a/changed.txt b/changed.txt
index 2222222..3333333 100644
--- a/changed.txt
+++ b/changed.txt
@@ -1 +1 @@
-before
+after
`,
    nameStatus: parseNameStatus('M\x00changed.txt\x00A\x00added.txt\x00'),
    // Deliberately not what the patch lines add up to: the counts must come from numstat.
    numstat: parseNumstat('7\t2\tchanged.txt\x009\t0\tadded.txt\x00'),
  })
  assert.equal(doc.base, 'abc123')
  assert.equal(doc.branch, 'workbench/run-1')
  assert.equal(doc.generatedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(doc.truncated, undefined)
  assert.deepEqual(doc.files.map(file => [file.path, file.status, file.additions, file.deletions, file.contentOmitted]), [
    ['changed.txt', 'M', 7, 2, false],
    ['added.txt', 'A', 9, 0, false],
  ])
  assert.deepEqual(doc.stats, { files: 2, additions: 16, deletions: 2 })
  assert.deepEqual(doc.files[0].hunks[0].lines[0], { type: 'del', oldNo: 1, newNo: null, text: 'before' })
  assert.deepEqual(doc.files[1].hunks[0].lines[0], { type: 'add', oldNo: null, newNo: 1, text: 'one' })
})

test('a row with no patch section is listed with its counts and no content', () => {
  const doc = buildDiffDocument({
    patch: String.raw`
diff --git a/c.txt b/c.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/c.txt
@@ -0,0 +1 @@
+added
diff --git a/a.txt b/a.txt
index 2222222..3333333 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-before
+after
`,
    nameStatus: parseNameStatus('M\x00a.txt\x00M\x00b.txt\x00A\x00c.txt\x00'),
    // c.txt is missing on purpose: its counts have to come from the patch lines.
    numstat: parseNumstat('1\t1\ta.txt\x004\t3\tb.txt\x00'),
  })
  assert.deepEqual(doc.files.map(file => [file.path, file.status, file.additions, file.deletions, file.contentOmitted, file.hunks.length]), [
    ['a.txt', 'M', 1, 1, false, 1],
    ['b.txt', 'M', 4, 3, true, 0],
    ['c.txt', 'A', 1, 0, false, 1],
  ])
  assert.deepEqual(doc.files[0].hunks[0].lines[1], { type: 'add', oldNo: null, newNo: 1, text: 'after' })
  assert.deepEqual(doc.stats, { files: 3, additions: 6, deletions: 4 })
})

test('without nameStatus everything comes from the patch', () => {
  const patch = String.raw`
diff --git a/added.txt b/added.txt
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/added.txt
@@ -0,0 +1,2 @@
+one
+two
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 2222222..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-old
diff --git a/old.txt b/new.txt
similarity index 100%
rename from old.txt
rename to new.txt
diff --git a/logo.png b/logo.png
index 3333333..4444444 100644
Binary files a/logo.png and b/logo.png differ
diff --git a/empty.txt b/empty.txt
new file mode 100644
index 0000000..e69de29
`
  const doc = buildDiffDocument({ patch })
  assert.deepEqual(doc.files.map(file => [file.path, file.oldPath, file.status, file.additions, file.deletions, file.binary, file.contentOmitted]), [
    ['added.txt', undefined, 'A', 2, 0, false, false],
    ['gone.txt', undefined, 'D', 0, 1, false, false],
    ['new.txt', 'old.txt', 'R', 0, 0, false, false],
    ['logo.png', undefined, 'M', 0, 0, true, false],
    ['empty.txt', undefined, 'A', 0, 0, false, false],
  ])
  assert.deepEqual(doc.stats, { files: 5, additions: 2, deletions: 1 })
  assert.equal(doc.base, null)

  const short = buildDiffDocument({ patch, limits: { maxFiles: 2 } })
  assert.deepEqual(short.files.map(file => file.path), ['added.txt', 'gone.txt'])
  assert.equal(short.truncated, true)
  assert.deepEqual(short.stats, { files: 2, additions: 2, deletions: 1 })
})

test('maxFiles keeps the first rows and says the list is short', () => {
  const rows = parseNameStatus('M\x00a.txt\x00M\x00b.txt\x00M\x00c.txt\x00')
  const counts = parseNumstat('1\t0\ta.txt\x002\t0\tb.txt\x003\t0\tc.txt\x00')
  const doc = buildDiffDocument({ patch: '', nameStatus: rows, numstat: counts, limits: { maxFiles: 2 } })
  assert.deepEqual(doc.files.map(file => [file.path, file.additions, file.contentOmitted]), [
    ['a.txt', 1, true],
    ['b.txt', 2, true],
  ])
  assert.equal(doc.truncated, true)
  assert.deepEqual(doc.stats, { files: 2, additions: 3, deletions: 0 })

  const whole = buildDiffDocument({ patch: '', nameStatus: rows, numstat: counts })
  assert.equal(whole.truncated, undefined)
  assert.equal(whole.files.length, 3)
})

test('buildDiffDocument never throws on nothing at all', () => {
  assert.deepEqual(buildDiffDocument(), {
    base: null,
    branch: null,
    tree: null,
    generatedAt: null,
    stats: { files: 0, additions: 0, deletions: 0 },
    files: [],
  })
  assert.deepEqual(buildDiffDocument({ patch: 42, nameStatus: 'nonsense', numstat: null }).files, [])
})

const gitAvailable = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

/**
 * A throwaway repository with real git in it. The caller's git configuration and
 * index are kept out so the output is the same on every machine: no global
 * quotePath, noprefix, autocrlf or hooks.
 */
function withRepository(run) {
  const dir = tempDir('wb-diff-')
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    delete env[name]
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    git('init', '-q')
    git('config', 'user.name', 'workbench test')
    git('config', 'user.email', 'test@localhost')
    git('config', 'commit.gpgsign', 'false')
    git('config', 'core.autocrlf', 'false')
    return run({ dir, git, write: (name, content) => writeFileSync(join(dir, name), content) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Commit what is on disk, then read the three outputs the adapter reads. */
function documentFor(git, base) {
  const diff = (...flags) => git('diff', '--cached', '-M', ...flags, base)
  return buildDiffDocument({
    base,
    branch: git('rev-parse', '--abbrev-ref', 'HEAD').trim(),
    generatedAt: '2026-01-01T00:00:00.000Z',
    patch: diff('--no-color', '-U3'),
    nameStatus: parseNameStatus(diff('--name-status', '-z')),
    numstat: parseNumstat(diff('--numstat', '-z')),
  })
}

const numbered = (count, label) => Array.from({ length: count }, (_, index) => `${label} ${index + 1}`)

test('real git output parses into the review document', { skip: gitAvailable ? false : 'git --version failed' }, () => {
  withRepository(({ dir, git, write }) => {
    write('modify.txt', `${numbered(20, 'line').join('\n')}\n`)
    write('delete.txt', `${numbered(3, 'doomed').join('\n')}\n`)
    write('rename-a.txt', `${numbered(6, 'alpha').join('\n')}\n`)
    write('pure.txt', 'first\nsecond\n')
    write('nonl.txt', 'first\nlast')
    write('bin.dat', Buffer.from([0, 1, 2, 3, 0, 255]))
    git('add', '-A')
    git('commit', '-q', '--no-verify', '-m', 'base')
    const base = git('rev-parse', 'HEAD').trim()

    write('added.txt', 'new file\nsecond line\n')
    const modified = numbered(20, 'line')
    modified[1] = 'line 2 changed'
    modified[17] = 'line 18 changed'
    write('modify.txt', `${modified.join('\n')}\n`)
    rmSync(join(dir, 'delete.txt'))
    git('mv', 'rename-a.txt', 'rename-b.txt')
    const renamed = numbered(6, 'alpha')
    renamed[2] = 'alpha 3 changed'
    write('rename-b.txt', `${renamed.join('\n')}\n`)
    git('mv', 'pure.txt', 'pure-renamed.txt')
    write('bin.dat', Buffer.from([0, 1, 2, 3, 0, 254, 7]))
    write('nonl.txt', 'first\nlast changed')
    write('sp ace.txt', 'spaced\n')
    write(`tab${TAB}here.txt`, 'tabbed\n')
    git('add', '-A')

    const doc = documentFor(git, base)
    assert.equal(doc.base, base)
    assert.equal(doc.truncated, undefined)
    assert.deepEqual(doc.files.map(file => file.path), [
      'added.txt', 'bin.dat', 'delete.txt', 'modify.txt', 'nonl.txt',
      'pure-renamed.txt', 'rename-b.txt', 'sp ace.txt', `tab${TAB}here.txt`,
    ])
    assert.deepEqual(doc.stats, { files: 9, additions: 8, deletions: 7 })
    assert.ok(doc.files.every(file => file.contentOmitted === false), 'nothing here is past a ceiling')

    const added = doc.files[0]
    assert.deepEqual([added.status, added.additions, added.deletions], ['A', 2, 0])
    assert.deepEqual(added.hunks, [{
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 2,
      lines: [
        { type: 'add', oldNo: null, newNo: 1, text: 'new file' },
        { type: 'add', oldNo: null, newNo: 2, text: 'second line' },
      ],
    }])

    const binary = doc.files[1]
    assert.deepEqual([binary.status, binary.binary, binary.hunks, binary.additions, binary.deletions], ['M', true, [], 0, 0])

    const deleted = doc.files[2]
    assert.deepEqual([deleted.status, deleted.additions, deleted.deletions], ['D', 0, 3])
    assert.deepEqual(deleted.hunks[0].lines.map(line => [line.type, line.oldNo, line.newNo, line.text]), [
      ['del', 1, null, 'doomed 1'],
      ['del', 2, null, 'doomed 2'],
      ['del', 3, null, 'doomed 3'],
    ])

    const changed = doc.files[3]
    assert.deepEqual([changed.status, changed.additions, changed.deletions], ['M', 2, 2])
    assert.deepEqual(changed.hunks.map(hunk => [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines]), [[1, 5, 1, 5], [15, 6, 15, 6]])
    assert.deepEqual(changed.hunks[0].lines[1], { type: 'del', oldNo: 2, newNo: null, text: 'line 2' })
    assert.deepEqual(changed.hunks[0].lines[2], { type: 'add', oldNo: null, newNo: 2, text: 'line 2 changed' })
    assert.deepEqual(changed.hunks[1].lines[4], { type: 'add', oldNo: null, newNo: 18, text: 'line 18 changed' })

    const noNewline = doc.files[4]
    assert.deepEqual([noNewline.status, noNewline.additions, noNewline.deletions], ['M', 1, 1])
    assert.deepEqual(noNewline.hunks[0].lines, [
      { type: 'ctx', oldNo: 1, newNo: 1, text: 'first' },
      { type: 'del', oldNo: 2, newNo: null, text: 'last' },
      { type: 'add', oldNo: null, newNo: 2, text: 'last changed' },
    ])

    const pure = doc.files[5]
    assert.deepEqual([pure.path, pure.oldPath, pure.status, pure.additions, pure.deletions, pure.hunks], ['pure-renamed.txt', 'pure.txt', 'R', 0, 0, []])

    const renamedFile = doc.files[6]
    assert.deepEqual([renamedFile.path, renamedFile.oldPath, renamedFile.status, renamedFile.additions, renamedFile.deletions], ['rename-b.txt', 'rename-a.txt', 'R', 1, 1])
    assert.deepEqual(renamedFile.hunks[0].lines.map(line => [line.type, line.oldNo, line.newNo, line.text]), [
      ['ctx', 1, 1, 'alpha 1'],
      ['ctx', 2, 2, 'alpha 2'],
      ['del', 3, null, 'alpha 3'],
      ['add', null, 3, 'alpha 3 changed'],
      ['ctx', 4, 4, 'alpha 4'],
      ['ctx', 5, 5, 'alpha 5'],
      ['ctx', 6, 6, 'alpha 6'],
    ])

    assert.deepEqual([doc.files[7].status, doc.files[7].additions, doc.files[7].hunks[0].lines[0].text], ['A', 1, 'spaced'])
    assert.deepEqual([doc.files[8].status, doc.files[8].additions, doc.files[8].hunks[0].lines[0].text], ['A', 1, 'tabbed'])
  })
})

test('a type change arrives as two sections for one row', { skip: gitAvailable ? false : 'git --version failed' }, () => {
  withRepository(({ dir, git, write }) => {
    write('type.txt', 'file content\n')
    git('add', '-A')
    git('commit', '-q', '--no-verify', '-m', 'base')
    const base = git('rev-parse', 'HEAD').trim()
    rmSync(join(dir, 'type.txt'))
    symlinkSync('target', join(dir, 'type.txt'))
    git('add', '-A')

    const [file] = documentFor(git, base).files
    // name-status says T; the document only knows A, M, D and R.
    assert.deepEqual([file.path, file.status, file.additions, file.deletions, file.contentOmitted], ['type.txt', 'M', 1, 1, false])
    assert.deepEqual(file.hunks.flatMap(hunk => hunk.lines.map(line => [line.type, line.text])), [
      ['del', 'file content'],
      ['add', 'target'],
    ])
  })
})

// ── the document ceiling ─────────────────────────────────────────────────────

/** `count` added files of `lines` short lines each: small as a patch, large as JSON. */
function widePatch(count, lines) {
  const body = Array.from({ length: lines }, (_, index) => `+${index}`).join('\n')
  return Array.from({ length: count }, (_, index) => [
    `diff --git a/file-${index}.txt b/file-${index}.txt`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/file-${index}.txt`,
    `@@ -0,0 +1,${lines} @@`,
    body,
    '',
  ].join('\n')).join('')
}

test('a change set past the document ceiling keeps the files that fit and says what it left out', () => {
  const patch = widePatch(6, 4000)
  const nameStatus = Array.from({ length: 6 }, (_, index) => ({ status: 'A', path: `file-${index}.txt` }))
  const numstat = nameStatus.map((row) => ({ additions: 4000, deletions: 0, path: row.path, binary: false }))
  const ceiling = 300 * 1024

  // The same change set, read from the patch alone and from git's three outputs.
  for (const input of [{ patch }, { patch, nameStatus, numstat }]) {
    const doc = buildDiffDocument({ ...input, limits: { maxDocumentBytes: ceiling } })
    assert.ok(doc.files.length >= 1 && doc.files.length < 6, `${doc.files.length} files kept`)
    assert.ok(Buffer.byteLength(JSON.stringify(doc), 'utf8') <= ceiling + 64 * 1024, 'the document is within the ceiling')
    assert.equal(doc.truncated, true)
    assert.equal(doc.truncatedReason, 'bytes')
    assert.equal(doc.omittedFiles, 6 - doc.files.length)
    assert.deepEqual(doc.files.map((file) => file.path), nameStatus.slice(0, doc.files.length).map((row) => row.path))
    assert.equal(doc.files[0].hunks[0].lines.length, 4000, 'the files that are kept are whole')
    assert.equal(doc.stats.files, doc.files.length)
  }
})

test('one file larger than the ceiling is still the change set the reviewer asked to see', () => {
  const doc = buildDiffDocument({ patch: widePatch(1, 4000), limits: { maxDocumentBytes: 10 * 1024 } })
  assert.equal(doc.files.length, 1)
  assert.equal(doc.files[0].hunks[0].lines.length, 4000)
  assert.equal(doc.truncated, undefined)
})

test('the file cap says why the list is short', () => {
  const doc = buildDiffDocument({ patch: widePatch(3, 2), limits: { maxFiles: 2 } })
  assert.deepEqual([doc.files.length, doc.truncated, doc.truncatedReason, doc.omittedFiles], [2, true, 'files', 1])
})

test('a change set within the ceiling is not marked at all', () => {
  const doc = buildDiffDocument({ patch: widePatch(3, 2) })
  assert.equal(doc.files.length, 3)
  assert.equal(doc.truncated, undefined)
  assert.equal(doc.truncatedReason, undefined)
  assert.equal(doc.omittedFiles, undefined)
})
