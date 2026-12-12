import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { integrationVerifyDriver, mergeRequestDriver } from './base-release.mjs';

test('both base drivers receive the operation and literal arguments through the native launcher', t => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs driver '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = join(root, 'driver.cjs');
  const arg = 'a & b | %name%';
  writeFileSync(entry, "const input = JSON.parse(require('node:fs').readFileSync(0,'utf8')); console.log(JSON.stringify([input,process.argv[2]]))");
  const shim = join(root, 'driver.cmd');
  writeFileSync(shim, '@node "%~dp0\\driver.cjs" %*\r\n');
  const driver = process.platform === 'win32' ? { command: shim, args: [arg] } : { command: process.execPath, args: [entry, arg] };
  const config = { mergedRelease: { base: { driver, verify_driver: driver } } };
  for (const [factory, operation] of [[mergeRequestDriver, 'ensure_merge_request'], [integrationVerifyDriver, 'verify_base_integration']]) {
    assert.equal(factory({}, root), null);
    assert.deepEqual(factory(config, root)({ repository: 'api' }), [{ repository: 'api', operation }, arg]);
  }
});
