'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { recoverStaleChromiumLocks } = require('../src/whatsapp');

async function makeProfile(t, lockOwner) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexabot-lock-test-'));
  const profileDir = path.join(root, 'profile');
  fs.mkdirSync(profileDir);

  fs.symlinkSync(lockOwner, path.join(profileDir, 'SingletonLock'));
  fs.symlinkSync(path.join(os.tmpdir(), 'org.chromium.test', 'SingletonSocket'), path.join(profileDir, 'SingletonSocket'));
  fs.symlinkSync('1234567890', path.join(profileDir, 'SingletonCookie'));

  t.after(async () => rm(root, { recursive: true, force: true }));
  return profileDir;
}

test('recovers stale same-host locks when the PID now belongs to the Node service', async t => {
  const profileDir = await makeProfile(t, `${os.hostname()}-${process.pid}`);

  const result = recoverStaleChromiumLocks(profileDir);

  assert.equal(result.recovered, true);
  assert.deepEqual(result.removed.sort(), [
    'SingletonCookie',
    'SingletonLock',
    'SingletonSocket'
  ]);

  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    assert.equal(fs.existsSync(path.join(profileDir, name)), false);
  }
});

test('recovers a stale lock from a previous container when no Chromium uses the profile', async t => {
  // Simulate a persisted lock from an old container whose PID has been reused
  // by the current Node test process.
  const profileDir = await makeProfile(t, `previous-container-${process.pid}`);

  const result = recoverStaleChromiumLocks(profileDir);

  assert.equal(result.recovered, true);
  assert.deepEqual(result.removed.sort(), [
    'SingletonCookie',
    'SingletonLock',
    'SingletonSocket'
  ]);
});

test('preserves locks while a Chromium process uses the exact profile', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nexabot-active-lock-test-'));
  const profileDir = path.join(root, 'profile');
  fs.mkdirSync(profileDir);

  fs.symlinkSync(`previous-container-${process.pid}`, path.join(profileDir, 'SingletonLock'));
  fs.symlinkSync(path.join(os.tmpdir(), 'org.chromium.test', 'SingletonSocket'), path.join(profileDir, 'SingletonSocket'));
  fs.symlinkSync('1234567890', path.join(profileDir, 'SingletonCookie'));

  const child = spawn(process.execPath, [
    '-e',
    'setInterval(() => {}, 1000)',
    'chromium',
    `--user-data-dir=${profileDir}`
  ], { stdio: 'ignore' });

  t.after(async () => {
    child.kill('SIGTERM');
    await rm(root, { recursive: true, force: true });
  });

  await new Promise(resolve => setTimeout(resolve, 100));

  const result = recoverStaleChromiumLocks(profileDir);

  assert.equal(result.recovered, false);
  assert.equal(result.reason, 'chromium-still-uses-profile');

  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    assert.equal(fs.lstatSync(path.join(profileDir, name)).isSymbolicLink(), true);
  }
});
