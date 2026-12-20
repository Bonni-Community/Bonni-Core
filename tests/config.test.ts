import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRuntimeConfig } from '../apps/api/dist/config/runtime.config.js';

test('x has a separate local development port and ignores production Core variables', () => {
  assert.deepEqual(readRuntimeConfig({ PORT: '3000', HOST: '0.0.0.0', DATABASE_URL: 'unused' }), {
    host: '127.0.0.1', port: 3110,
  });
});

test('invalid ports fail before binding', () => {
  for (const port of ['', '0', '-1', '65536', '3000.5', '12abc', 'Infinity', ' 3110']) {
    assert.throws(() => readRuntimeConfig({ BONNI_X_PORT: port }), /BONNI_X_PORT/);
  }
  assert.equal(readRuntimeConfig({ BONNI_X_PORT: '3111' }).port, 3111);
});

test('development entry binds to loopback independently of production Core variables', () => {
  for (const host of ['', '0.0.0.0', '::', '192.168.1.2', 'localhost']) {
    assert.throws(() => readRuntimeConfig({ BONNI_X_HOST: host }), /BONNI_X_HOST/);
  }
  assert.equal(readRuntimeConfig({ BONNI_X_HOST: '::1' }).host, '::1');
});
