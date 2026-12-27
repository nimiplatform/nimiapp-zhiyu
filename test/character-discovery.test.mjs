import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';

test('handoff rejects malformed, ambiguous and oversized source references and clears consumed/dismissed hash', async () => {
  const { readZhiyuCharacterHandoff, clearZhiyuCharacterHandoffHash } = await import('../src/web/character-handoff.ts');
  const ref = { kind: 'personaCharacter', id: 'one', worldId: 'world', ownerAccountId: 'author', sourceHash: 'a'.repeat(64) };
  const fragment = '#' + new URLSearchParams({ sourceRef: JSON.stringify(ref) });
  assert.deepEqual(readZhiyuCharacterHandoff(fragment), { ref });
  assert.equal(readZhiyuCharacterHandoff('#other'), null);
  for (const invalid of [fragment + '&sourceRef=second', fragment + '&partner=other', '#sourceRef=%7B',
    '#sourceRef=' + 'a'.repeat(8192), '#' + new URLSearchParams({ sourceRef: JSON.stringify({ ...ref, sourceHash: '' }) })]) {
    assert.deepEqual(readZhiyuCharacterHandoff(invalid), { invalid: true });
  }
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://zhiyu.localhost:4472/?tab=1' + fragment });
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom.window });
  try {
    clearZhiyuCharacterHandoffHash();
    assert.equal(dom.window.location.hash, '');
    assert.equal(dom.window.location.search, '?tab=1');
    dom.window.history.replaceState(null, '', '/?tab=1#unrelated');
    clearZhiyuCharacterHandoffHash();
    assert.equal(dom.window.location.hash, '#unrelated', 'unrelated hashes remain untouched');
  } finally {
    dom.window.close();
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else delete globalThis.window;
  }
});

test('discovery preserves pages and selected source, explicitly connects, handles empty sourceRef lookup, and ignores departed results', async () => {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const values = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, React, IS_REACT_ACT_ENVIRONMENT: true };
  const before = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const { createRoot } = await import('react-dom/client');
  const { ZhiyuCharacterDiscovery, characterKey } = await import('../src/shell/discovery/ZhiyuCharacterDiscovery.tsx');
  const { ZhiyuLanguage } = await import('../src/production/locale.ts');
  const { createZhiyuNavigation } = await import('../src/shell/app/navigation.tsx');
  const navigation = createZhiyuNavigation();
  const partner = { agentHandle: 'opaque-partner', displayName: 'Wren' };
  const character = id => ({ sourceRef: { kind: 'personaCharacter', id, worldId: 'world', sourceHash: 'a'.repeat(64), ownerAccountId: 'author' }, displayName: id, summary: 'Public source', worldName: 'World', disposition: '', traits: [], topics: [], connectable: true, existingPartner: null, avatarUrl: null });
  const one = character('One'), two = character('Two');
  two.summary = '一段未经翻译的介绍。';
  two.traits = ['GENTLE', 'HUMOROUS', 'keeps tapes'];
  two.avatarUrl = 'https://cdn.example.test/avatar.webp';
  const media = {
    profileCoverUrl: 'https://cdn.example.test/cover.webp', portraitUrl: 'https://cdn.example.test/portrait.webp',
    voicePreviewUrl: 'https://cdn.example.test/audio-preview.mp3', referenceImageUrls: ['https://cdn.example.test/front.webp'], hasUnavailableMedia: false,
  };
  let replacement, stillAvailable = true;
  const reads = [], connects = [], reached = [], worlds = [];
  let inventoryKey = 'initial';
  let query = '', exact, returnEmptyForExact = false;
  const externallyOwned = new Set();
  let finish;
  const client = {
    async listCharacters(input) {
      reads.push(input);
      if (input.sourceRef && returnEmptyForExact) {
        return { items: [], nextCursor: '' };
      }
      const item = input.sourceRef ? replacement ?? { ...two, sourceRef: input.sourceRef, connectable: stillAvailable, publicMedia: media } : input.cursor ? { ...two, publicMedia: media } : one;
      return { items: [{ ...item, existingPartner: externallyOwned.has(item.sourceRef.id) ? partner : null }],
        nextCursor: input.sourceRef || input.cursor || input.query ? '' : 'page-two' };
    },
    connectCharacter(input) { connects.push(input); return new Promise(resolve => { finish = resolve; }); },
  };
  const cache = new Map();
  const root = createRoot(document.getElementById('root'));
  let selected, language = 'zh';
  const render = async () => act(async () => root.render(React.createElement(ZhiyuLanguage.Provider, { value: language },
    React.createElement(ZhiyuCharacterDiscovery, { client, cache, inventoryKey, query, selectedKey: selected, sourceRef: exact,
      onSearch() {}, onSelect(value) { selected = value; }, onBack() {}, onPartner: value => reached.push(value), openWorld: async value => { worlds.push(value); } }))));
  const click = async text => { const button = [...document.querySelectorAll('button')].find(b => b.textContent.includes(text)); assert.ok(button, text); await act(async () => button.click()); };
  try {
    await render();
    assert.equal(connects.length, 0);
    language = 'en'; await render();
    assert.ok(document.querySelector('[aria-label="Discover characters"]'));
    assert.ok(document.querySelector('input[aria-label="Search characters"]'));
    assert.equal(reads.length, 1);
    language = 'zh'; await render();
    await click('查看更多角色');
    assert.deepEqual(reads.map(value => value.cursor), [undefined, 'page-two']);
    await click('Two'); await render();
    assert.equal(selected, characterKey(two));
    assert.deepEqual(reads.at(-1), { sourceRef: two.sourceRef });
    assert.equal(document.querySelector('audio')?.getAttribute('src'), media.voicePreviewUrl);
    assert.equal(document.querySelector('audio')?.getAttribute('controlslist'), 'nodownload');
    assert.equal(document.querySelector('img[alt="角色封面"]')?.getAttribute('src'), media.profileCoverUrl);
    assert.equal(document.querySelector('img[alt="角色肖像"]')?.getAttribute('src'), media.portraitUrl);
    assert.equal(document.querySelector('img[alt="形象参考图 1"]')?.getAttribute('src'), media.referenceImageUrls[0]);
    assert.equal(cache.get('').items.some(item => item.publicMedia), false);
    assert.match(document.body.textContent, /温柔 · 幽默 · keeps tapes/);
    const beforeErrorReads = reads.length;
    await act(async () => {
      document.querySelector('img[alt="角色封面"]').dispatchEvent(new dom.window.Event('error'));
      document.querySelector('.zhiyu-discovery__identity img').dispatchEvent(new dom.window.Event('error'));
    });
    assert.equal(document.querySelector('.zhiyu-discovery__identity img'), null);
    assert.equal(document.querySelector('.zhiyu-discovery__identity .zhiyu-discovery__initial')?.textContent, 'T');
    assert.equal(document.querySelector('audio')?.getAttribute('src'), media.voicePreviewUrl);
    assert.match(document.body.textContent, /部分图片暂时没有加载出来/);
    await click('重新读取素材');
    assert.deepEqual(reads.slice(beforeErrorReads), [{ sourceRef: two.sourceRef }]);
    assert.ok(document.querySelector('.zhiyu-discovery__identity img'));
    assert.ok(document.querySelector('img[alt="角色封面"]'));
    assert.equal(connects.length, 0);
    await click('在 Home 查看世界'); assert.deepEqual(worlds, ['world']);
    // Between review and action a matching name can now have a different
    // edition. Do not use the catalog hint or show the stale sample.
    replacement = { ...two, sourceRef: { ...two.sourceRef, sourceHash: 'b'.repeat(64) }, publicMedia: media };
    await click('成为伙伴并聊天');
    assert.equal(connects.length, 0);
    assert.equal(document.querySelector('audio'), null);
    assert.match(document.body.textContent, /这版资料可能已变化/);
    replacement = undefined;
    await click('重新读取');
    assert.ok(document.querySelector('audio'));
    stillAvailable = false;
    media.hasUnavailableMedia = true;
    media.voicePreviewUrl = 'https://cdn.example.test/original.bin?grant=private';
    await click('成为伙伴并聊天');
    assert.equal(connects.length, 0);
    assert.equal(document.querySelector('audio'), null, 'an original file is never offered for playback');
    assert.match(document.body.textContent, /目前无法成为伙伴/);
    assert.match(document.body.textContent, /部分图片或试音/);
    stillAvailable = true;
    media.hasUnavailableMedia = false;
    media.voicePreviewUrl = 'https://cdn.example.test/audio-preview.mp3';
    query = 'One'; selected = undefined; await render();
    assert.equal(document.querySelector('audio'), null);
    query = ''; selected = characterKey(two); await render();
    const beforeRefresh = reads.length;
    externallyOwned.add('One'); inventoryKey = 'partner-added-in-home';
    await render();
    assert.deepEqual(reads.slice(beforeRefresh), [{ query: '' }, { query: '', cursor: 'page-two' }, { sourceRef: two.sourceRef }]);
    assert.equal(cache.get('').items.length, 2, 'inventory refresh preserves the loaded depth');
    assert.deepEqual(cache.get('').items[0].existingPartner, partner);
    assert.equal(selected, characterKey(two), 'the current detail remains selected');
    query = 'One'; selected = characterKey(one); await render();
    assert.ok(document.body.textContent.includes('已是你的伙伴'), 'another cached query is refreshed when revisited');
    assert.deepEqual(reads.at(-1), { sourceRef: one.sourceRef }, 'reopening a partner verifies the current public edition');
    assert.equal(document.querySelector('audio')?.getAttribute('src'), media.voicePreviewUrl);
    assert.equal(document.querySelector('img[alt="角色封面"]')?.getAttribute('src'), media.profileCoverUrl);
    assert.equal(document.querySelector('audio').preload, 'metadata');
    assert.match(document.body.textContent, /初遇时的设定/);
    returnEmptyForExact = true;
    selected = undefined; await render();
    selected = characterKey(one); await render();
    assert.equal(document.querySelector('audio'), null);
    assert.equal(document.querySelector('img[alt="角色封面"]'), null);
    assert.match(document.body.textContent, /你仍可继续聊天/);
    assert.match(document.body.textContent, /重新读取公开名片/);
    await click('继续聊天');
    assert.deepEqual(reached.splice(0), [partner], 'private chat is accessible even without public media');
    assert.equal(connects.length, 0);
    returnEmptyForExact = false;
    await click('重新读取公开名片');
    assert.equal(document.querySelector('audio')?.getAttribute('src'), media.voicePreviewUrl);
    assert.equal(connects.length, 0, 'refreshing a profile never issues a new connection');
    query = ''; selected = characterKey(two); await render();
    const readsBeforeSwitch = reads.length;
    language = 'en'; await render();
    assert.ok(document.body.textContent.includes(two.summary));
    assert.equal(reads.length, readsBeforeSwitch);
    assert.equal(cache.get('').items[1].publicMedia, undefined);
    assert.ok(document.querySelector('audio'));
    replacement = { ...two, publicMedia: { ...media, voicePreviewUrl: '', hasUnavailableMedia: true } };
    await click('Become companions and chat'); assert.deepEqual(connects[0].sourceRef, two.sourceRef);
    language = 'zh'; await render();
    assert.ok(document.body.textContent.includes('正在进入…'));
    assert.equal(connects.length, 1);
    await act(async () => finish({ partner, created: true })); assert.deepEqual(reached, [partner]);
    await render(); assert.ok(document.body.textContent.includes('已是你的伙伴'));
    assert.equal(document.querySelector('audio'), null, 'connecting must not restore an obsolete preview');
    replacement = undefined;
    exact = two.sourceRef;
    externallyOwned.add('Two');
    await render();
    assert.deepEqual(reads.at(-1), { sourceRef: two.sourceRef });
    assert.equal(connects.length, 1, 'arriving via Home does not create or open a partner');
    await click('继续聊天');
    assert.deepEqual(reached, [partner, partner]);
    assert.equal(connects.length, 1, 'continuing uses the session-owned partner and cannot reacquire it');
    // P1 #12: empty exact lookup renders not-found + retry instead of spinning forever.
    returnEmptyForExact = true;
    exact = { ...one.sourceRef, id: 'missing-character' };
    await render();
    assert.ok(document.body.textContent.includes('未找到来自 Home 的角色'), 'empty exact lookup shows clear not-found message');
    assert.equal(document.body.textContent.includes('正在核实来自 Home 的角色'), false, 'must not spin forever on verifying copy');
    returnEmptyForExact = false;
    await click('重新读取');
    assert.equal(document.querySelector('h2').textContent, 'Two', 'retry button re-fetches exact lookup');
    replacement = { ...two, sourceRef: { ...two.sourceRef, ownerAccountId: 'other' }, publicMedia: media };
    exact = { ...two.sourceRef };
    await render();
    assert.match(document.body.textContent, /无法核实/);
    assert.equal(document.querySelector('audio'), null);
    replacement = undefined;
    const originalList = client.listCharacters;
    client.listCharacters = async () => { throw Object.assign(new Error('Internal details'), { reasonCode: 'LOCAL_APP_ACCESS_DENIED' }); };
    exact = { ...one.sourceRef, id: 'denied' };
    await render();
    assert.match(document.querySelector('[role="alert"]').textContent, /权限/);
    language = 'en'; await render();
    assert.match(document.querySelector('[role="alert"]').textContent, /check access for Zhiyu/);
    assert.doesNotMatch(document.body.textContent, /Internal details|discoveryDenied/);
    client.listCharacters = originalList;
    language = 'zh';
    exact = two.sourceRef;
    externallyOwned.delete('Two'); inventoryKey = 'partner-removed-in-home'; await render();
    await click('成为伙伴并聊天');
    await act(async () => root.unmount());
    await act(async () => finish({ partner, created: true })); assert.equal(reached.length, 2);
    assert.equal(cache.get('').items.length, 2);
    await navigation.push({ id: 'partner', agentHandle: 'previous-partner' });
    await navigation.push({ id: 'discover', agentHandle: 'previous-partner', query: 'Two', sourceKey: characterKey(two) });
    await navigation.push({ id: 'partner', agentHandle: 'new-partner' });
    await navigation.back();
    assert.equal(navigation.getSnapshot().current.destination.query, 'Two');
    assert.equal(navigation.getSnapshot().current.destination.sourceKey, characterKey(two));
  } finally {
    navigation.dispose(); dom.window.close();
    for (const [key, descriptor] of before) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});
