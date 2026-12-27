import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Search } from 'lucide-react';
import { Button, SearchField } from '@nimiplatform/kit/ui';
import { createNimiClientId } from '@nimiplatform/sdk';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { NimiAppCharacterDiscoveryClient, NimiAppCharacterSource, NimiAppCharacterSourceRef, NimiLocalAppAgentReference } from '@nimiplatform/sdk/app';
import { useZhiyuTransportConnected } from '../../production/transport-context.js';

import { CharacterPublicMedia, DiscoveryAvatar } from './CharacterPublicMedia.js';
import { useZhiyuCopy } from '../../production/locale.js';

type Page = { items: readonly NimiAppCharacterSource[]; nextCursor: string; pages: number; inventoryKey: string };
export type ZhiyuCharacterCache = Map<string, Page>;
export const characterKey = ({ sourceRef: ref }: NimiAppCharacterSource) =>
  JSON.stringify([ref.kind, ref.worldId, ref.id, ref.kind === 'personaCharacter' ? ref.ownerAccountId : ref.worldEntityRef.entityId]);

function sameSource(a: NimiAppCharacterSourceRef, b: NimiAppCharacterSourceRef) {
  return a.kind === b.kind && a.worldId === b.worldId && a.id === b.id && a.sourceHash === b.sourceHash
    && (a.kind === 'personaCharacter' ? b.kind === 'personaCharacter' && a.ownerAccountId === b.ownerAccountId
      : b.kind === 'worldCharacter' && a.worldEntityRef.worldId === b.worldEntityRef.worldId && a.worldEntityRef.entityId === b.worldEntityRef.entityId);
}

async function readExact(client: NimiAppCharacterDiscoveryClient, sourceRef: NimiAppCharacterSourceRef) {
  const { items, nextCursor } = await client.listCharacters({ sourceRef });
  if (nextCursor || items.length > 1 || (items[0] && !sameSource(items[0].sourceRef, sourceRef))) throw new Error('Character changed.');
  return items[0];
}
function needsDetail(item?: NimiAppCharacterSource) {
  return item?.sourceRef.kind === 'personaCharacter';
}
type DiscoveryError = 'unavailableEdition' | 'discoveryDenied' | 'verificationFailed' | 'searchFailed' | 'connectFailed' | 'openWorldFailed';
function discoveryFailure(error: unknown, fallback: DiscoveryError): DiscoveryError {
  const reason = extractNimiErrorFields(error).reasonCode;
  return ['LOCAL_APP_ACCESS_DENIED', 'LOCAL_APP_OPERATION_UNAVAILABLE', 'runtime-permission-denied'].includes(reason ?? '')
    ? 'discoveryDenied' : fallback;
}

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.character-discovery
export function ZhiyuCharacterDiscovery({ client, cache, inventoryKey, query, selectedKey, sourceRef, onSearch, onSelect, onPartner, onBack, openWorld }: {
  client: NimiAppCharacterDiscoveryClient; cache: ZhiyuCharacterCache; inventoryKey: string; query: string; selectedKey?: string; sourceRef?: NimiAppCharacterSourceRef;
  onSearch(query: string): void; onSelect(key?: string): void; onPartner(partner: NimiLocalAppAgentReference): void;
  onBack(): void; openWorld?: (worldId: string) => Promise<void>;
}) {
  const { copy } = useZhiyuCopy();
  const transportConnected = useZhiyuTransportConnected();
  const [input, setInput] = useState(query);
  const [page, setPage] = useState<Page | null>(() => (sourceRef ? null : cache.get(query) ?? null));
  const [loading, setLoading] = useState(false), [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<DiscoveryError | null>(null);
  const generation = useRef(0), pending = useRef(false);
  // Verified media lives only on the open detail, never in search results.
  const [detail, setDetail] = useState<{ card: NimiAppCharacterSource; item: NimiAppCharacterSource } | null>(null);
  async function read(append = false, cached?: Page) {
    if (pending.current || !transportConnected) return;
    pending.current = true;
    const current = generation.current;
    setLoading(true); setError(null); setDetail(null);
    if (sourceRef) setPage(null);
    let failure: DiscoveryError = sourceRef ? 'verificationFailed' : 'searchFailed';
    try {
      let result: Page;
      if (sourceRef) {
        const item = await readExact(client, sourceRef);
        if (current !== generation.current) return;
        result = { nextCursor: '', pages: 1, inventoryKey, items: item ? [item] : [] };
      } else if (cached) {
        result = cached;
      } else {
        const previous = cache.get(query);
        const pagesToRead = append ? 1 : previous?.pages ?? 1;
        let nextCursor = append ? previous?.nextCursor ?? '' : '';
        let pages = append ? previous?.pages ?? 0 : 0;
        const items = append ? [...(previous?.items ?? [])] : [];
        // Refresh the already loaded depth with fresh cursors. Keep the current
        // list and selection visible until the complete replacement is available.
        for (let index = 0; index < pagesToRead; index++) {
          const next = await client.listCharacters({ query, ...(nextCursor ? { cursor: nextCursor } : {}) });
          if (current !== generation.current) return;
          for (const item of next.items) {
            const { publicMedia: _detail, ...summary } = item as typeof item & { publicMedia?: unknown };
            items.push(summary);
          }
          nextCursor = next.nextCursor;
          pages++;
          if (!nextCursor) break;
        }
        result = { nextCursor, pages, inventoryKey, items: [...new Map(items.map(item => [characterKey(item), item])).values()] };
      }
      if (!sourceRef) cache.set(query, result);
      setPage(result);
      const card = !sourceRef && selectedKey ? result.items.find(value => characterKey(value) === selectedKey) : undefined;
      if (card && needsDetail(card)) {
        failure = 'unavailableEdition';
        const item = await readExact(client, card.sourceRef);
        if (current !== generation.current) return;
        if (!item) throw new Error('Missing character detail.');
        setDetail({ card, item });
      }
    } catch (error) {
      if (current === generation.current) setError(discoveryFailure(error, failure));
    } finally {
      if (current === generation.current) { pending.current = false; setLoading(false); }
    }
  }
  useEffect(() => {
    setDetail(null);
    if (!transportConnected) {
      generation.current++; pending.current = false; setConnecting(false); setLoading(false);
      if (sourceRef) setPage(null);
      return;
    }
    generation.current++; pending.current = false; setConnecting(false); setLoading(false); setError(null); setInput(query);
    const cached = sourceRef ? undefined : cache.get(query);
    setPage(cached ?? null);
    if (!cached || cached.inventoryKey !== inventoryKey) void read();
    else if (selectedKey && needsDetail(cached.items.find(item => characterKey(item) === selectedKey))) void read(false, cached);
    return () => { generation.current++; pending.current = false; };
  }, [query, sourceRef, client, cache, selectedKey, inventoryKey, transportConnected]);
  const card = sourceRef ? undefined : page?.items.find(item => characterKey(item) === selectedKey);
  const exact = sourceRef && page?.items[0] && sameSource(page.items[0].sourceRef, sourceRef) ? page.items[0] : undefined;
  const reviewed = detail && detail.card === card ? detail.item : undefined;
  const selected = page?.inventoryKey !== inventoryKey || !transportConnected ? undefined
    : sourceRef ? exact : needsDetail(card) ? reviewed : card;
  // Public detail and the private conversation have different lifetimes.
  // Keep an inventory-verified shortcut during a slow or failed public read.
  const resume = selected ? selected.existingPartner
    : transportConnected && page?.inventoryKey === inventoryKey ? card?.existingPartner : undefined;
  async function connect(item: NimiAppCharacterSource) {
    if (pending.current || !transportConnected || item.existingPartner) return;
    pending.current = true; setConnecting(true); setError(null);
    const current = generation.current;
    try {
      let latest = item;
      if (item.sourceRef.kind === 'personaCharacter') {
        try {
          const verified = await readExact(client, item.sourceRef);
          if (!verified) throw new Error('No current detail.');
          latest = verified;
        } catch (failure) {
          if (current === generation.current) {
            setError(discoveryFailure(failure, sourceRef ? 'verificationFailed' : 'unavailableEdition'));
            if (sourceRef) setPage(null);
            setDetail(null);
          }
          return;
        }
        if (current !== generation.current) return;
        if (sourceRef && page) setPage({ ...page, items: [latest] });
        else if (card) setDetail({ card, item: latest });
        if (latest.existingPartner) { onPartner(latest.existingPartner); return; }
        if (!latest.connectable) return;
      }
      const result = await client.connectCharacter({ sourceRef: item.sourceRef, requestId: createNimiClientId('zhiyu-character') });
      if (current !== generation.current) return;
      if (page) {
        const updated = { ...page, items: page.items.map(value => characterKey(value) === characterKey(item) ? { ...(sourceRef ? latest : value), existingPartner: result.partner } : value) };
        if (!sourceRef) cache.set(query, updated);
        setPage(updated);
        const currentCard = updated.items.find(value => characterKey(value) === selectedKey);
        if (currentCard && reviewed) setDetail({ card: currentCard, item: { ...latest, existingPartner: result.partner } });
      }
      onPartner(result.partner);
    } catch (error) {
      if (current === generation.current) setError(discoveryFailure(error, 'connectFailed'));
    } finally {
      if (current === generation.current) { pending.current = false; setConnecting(false); }
    }
  }
  return <section className="zhiyu-discovery" aria-label={copy.discover}>
    <header className="zhiyu-discovery__header">
      <Button tone="ghost" size="sm" leadingIcon={<ArrowLeft size={16} />} onClick={selectedKey || sourceRef ? () => onSelect() : onBack}>{selectedKey || sourceRef ? copy.backToList : copy.backToChat}</Button>
      <div className="zhiyu-discovery__title">
        <h2>{selected?.displayName ?? resume?.displayName ?? copy.discover}</h2>
        {resume && <Button disabled={connecting} onClick={() => onPartner(resume)}>{copy.continueChat}</Button>}
      </div>
      {resume && (selected ?? card)?.sourceRef.kind === 'personaCharacter' && <p>{copy.privateContinuity}</p>}
      {!selected && !resume && <p>{copy.discoverDescription}</p>}
    </header>
    {error && <div role="alert" className="zhiyu-discovery__notice">{error === 'unavailableEdition' && resume ? copy.profileChanged : copy[error]} <Button tone="ghost" size="sm" disabled={!transportConnected || loading || connecting} onClick={() => void read()}>{error === 'unavailableEdition' ? copy.refreshProfile : copy.reload}</Button></div>}
    {selected ? <div className="zhiyu-discovery__detail">
      <CharacterPublicMedia key={characterKey(selected) + selected.sourceRef.sourceHash} item={selected}
        busy={!transportConnected || loading || connecting} reload={() => void read(false, sourceRef ? undefined : page ?? undefined)} />
      <p className="whitespace-pre-wrap">{selected.summary}</p>
      {selected.disposition && <div><h3>{copy.personality}</h3><p className="whitespace-pre-wrap">{selected.disposition}</p></div>}
      {selected.traits.length > 0 && <div><h3>{copy.traits}</h3><p>{selected.traits.map(value => Object.hasOwn(copy.traitNames, value) ? copy.traitNames[value as keyof typeof copy.traitNames] : value).join(' · ')}</p></div>}
      {selected.topics.length > 0 && <div><h3>{copy.topics}</h3><p>{selected.topics.join(' · ')}</p></div>}
      <div className="zhiyu-discovery__actions">{!resume && <Button disabled={!transportConnected || loading || connecting || !selected.connectable} onClick={() => void connect(selected)}>{connecting ? copy.connecting : copy.becomeCompanions}</Button>}
      {openWorld && <Button tone="secondary" disabled={!transportConnected || connecting} trailingIcon={<ArrowUpRight size={16} />} onClick={() => void openWorld(selected.sourceRef.worldId).catch(() => setError('openWorldFailed'))}>{copy.openWorld}</Button>}</div>
      {!selected.connectable && !selected.existingPartner && <p role="status">{copy.cannotConnect}</p>}
    </div> : !transportConnected ? null : card && (needsDetail(card) || loading) ? (
      error ? null : <p role="status">{copy.checkingEdition}</p>
    ) : sourceRef ? (
      error ? null
        : (loading || !page) ? <p role="status">{copy.checkingCharacter}</p>
          : <div role="status" className="zhiyu-discovery__notice">
              {copy.missingCharacter}{' '}
              <Button tone="ghost" size="sm" disabled={!transportConnected || loading || connecting} onClick={() => void read()}>{copy.reload}</Button>
            </div>
    ) : <>
      <form className="zhiyu-discovery__search" onSubmit={event => { event.preventDefault(); onSearch(input.trim()); }}><SearchField aria-label={copy.searchCharacters} placeholder={copy.searchHint} maxLength={256} value={input} onChange={event => setInput(event.target.value)} onClear={() => { setInput(''); onSearch(''); }} clearLabel={copy.clearSearch} /><Button tone="secondary" leadingIcon={<Search size={16} />} type="submit" disabled={!transportConnected || loading}>{copy.search}</Button></form>
      {selectedKey && page && <p role="status">{copy.noLongerListed}</p>}
      {loading && !page && <p role="status">{copy.searching}</p>}
      {page && page.items.length === 0 && <p role="status">{query ? copy.noMatches : copy.noneAvailable}</p>}
      <div className="zhiyu-discovery__list">{page?.items.map(item => <button type="button" className="zhiyu-discovery__row" key={characterKey(item)} onClick={() => onSelect(characterKey(item))} disabled={connecting}>
        <DiscoveryAvatar key={item.sourceRef.sourceHash} item={item}/>
        <span className="zhiyu-discovery__row-copy"><strong>{item.displayName}</strong><span>{item.worldName}{item.existingPartner ? ` · ${copy.existing}` : ''}</span><span className="zhiyu-discovery__summary">{item.summary}</span></span>
      </button>)}</div>
      {!(error && !page) && <div className="zhiyu-discovery__actions">{page?.nextCursor && <Button tone="secondary" disabled={!transportConnected || loading} onClick={() => void read(true)}>{loading ? copy.loading : copy.moreCharacters}</Button>}<Button tone="ghost" disabled={!transportConnected || loading} onClick={() => void read()}>{copy.refresh}</Button></div>}
    </>}
  </section>;
}
