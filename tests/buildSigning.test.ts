import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

// Prueft, welche Identitaet swift/build.sh waehlt. Das Skript laeuft als Kopie in
// einem Temp-Verzeichnis (es schreibt nach ../bin) und mit Attrappen fuer die
// macOS-Werkzeuge: kein Test beruehrt den echten Schluesselbund.
const DEVELOPER_ID = 'Developer ID Application: Example (TEAM000000)'
const APPLE_DEVELOPMENT = 'Apple Development: Example (DEV0000000)'

let dir: string

function stub(name: string, body: string): void {
  const file = join(dir, 'stubs', name)
  writeFileSync(file, `#!/bin/bash\n${body}\n`)
  chmodSync(file, 0o755)
}

function build(keychain: string[], env: Record<string, string> = {}) {
  writeFileSync(join(dir, 'keychain'), keychain.map((name, i) => `  ${i + 1}) ABCDEF "${name}"\n`).join(''))
  const result = spawnSync('bash', [join(dir, 'swift', 'build.sh')], {
    encoding: 'utf8',
    env: { PATH: `${join(dir, 'stubs')}:${process.env.PATH}`, STUB_DIR: dir, ...env },
  })
  const log = join(dir, 'codesign.log')
  const args = existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : []
  return {
    status: result.status,
    stderr: result.stderr,
    args,
    identity: args[args.indexOf('--sign') + 1],
    compiled: existsSync(join(dir, 'swiftc.log')),
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'build-signing-'))
  mkdirSync(join(dir, 'swift'))
  mkdirSync(join(dir, 'stubs'))
  copyFileSync(join(import.meta.dirname, '..', 'swift', 'build.sh'), join(dir, 'swift', 'build.sh'))
  stub('security', 'cat "$STUB_DIR/keychain"')
  stub('swiftc', 'echo called >>"$STUB_DIR/swiftc.log"')
  stub('lipo', 'exit 0')
  stub('codesign', 'printf "%s\\n" "$@" >>"$STUB_DIR/codesign.log"')
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('swift/build.sh signing identity', () => {
  test('picks Apple Development, not the Developer ID listed before it', () => {
    const result = build([DEVELOPER_ID, APPLE_DEVELOPMENT])
    expect(result.status).toBe(0)
    expect(result.identity).toBe(APPLE_DEVELOPMENT)
    expect(result.args).toContain('--entitlements')
  })

  test('signs ad hoc with a warning when only a Developer ID exists', () => {
    const result = build([DEVELOPER_ID])
    expect(result.status).toBe(0)
    expect(result.identity).toBe('-')
    expect(result.stderr).toContain('signing ad hoc')
  })

  test('refuses an explicit Developer ID outside CI before compiling', () => {
    const result = build([DEVELOPER_ID], { CODESIGN_IDENTITY: DEVELOPER_ID })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('only used in CI')
    expect(result.compiled).toBe(false)
    expect(result.args).toEqual([])
  })

  test('signs with an explicit Developer ID in CI', () => {
    const result = build([DEVELOPER_ID], { CODESIGN_IDENTITY: DEVELOPER_ID, CI: 'true' })
    expect(result.status).toBe(0)
    expect(result.identity).toBe(DEVELOPER_ID)
    expect(result.args).toContain('runtime')
  })

  // Ein Hash oder Namensteil wuerde die Pruefung auf die Developer ID umgehen.
  test('refuses an identity it cannot classify', () => {
    const result = build([DEVELOPER_ID], { CODESIGN_IDENTITY: '4KTGF63CD2' })
    expect(result.status).toBe(1)
    expect(result.args).toEqual([])
  })
})
