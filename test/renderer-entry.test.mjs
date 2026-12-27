import assert from 'node:assert/strict';
import test from 'node:test';
import { zhiyuRendererEntry } from '../src-electron/renderer-entry.ts';

test('the desktop supervisor can select the development page from its packaged Host', () => {
  const origin = 'http://127.0.0.1:1472';
  const flag = '--nimi-dev-renderer-url=' + origin;
  const built = 'file:///app/dist/index.html';
  assert.equal(zhiyuRendererEntry([flag], false, built), origin + '/');
  assert.equal(zhiyuRendererEntry([], false, built, origin), origin + '/');
  assert.throws(() => zhiyuRendererEntry([], false, built, 'https://example.org:1472'));
  assert.equal(zhiyuRendererEntry([], true, built, origin), built);
  assert.throws(() => zhiyuRendererEntry([flag], true, built));
  assert.throws(() => zhiyuRendererEntry([flag, flag], false, built));
  for (const item of ['--nimi-dev-renderer-url', '--nimi-dev-renderer-url=', flag + '/other', flag + '?search', '--nimi-dev-renderer-url=https://example.org:1472']) {
    assert.throws(() => zhiyuRendererEntry([item], false, built));
  }
});
