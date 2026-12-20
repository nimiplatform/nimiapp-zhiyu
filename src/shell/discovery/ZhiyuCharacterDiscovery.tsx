import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Search } from 'lucide-react';
import { Button, SearchField } from '@nimiplatform/kit/ui';
import { createNimiClientId } from '@nimiplatform/sdk';
import { extractNimiErrorFields } from '@nimiplatform/sdk/types';
import type { NimiAppCharacterDiscoveryClient, NimiAppCharacterSource, NimiAppCharacterSourceRef, NimiLocalAppAgentReference } from '@nimiplatform/sdk/app';
import { useZhiyuTransportConnected } from '../../production/transport-context.js';

import { useZhiyuCopy } from '../../production/locale.js';

type Page = { items: readonly NimiAppCharacterSource[]; nextCursor: string; pages: number; inventoryKey: string };
export type ZhiyuCharacterCache = Map<string, Page>;
export const characterKey = (item: NimiAppCharacterSource) => `${item.sourceRef.kind}:${item.sourceRef.worldId}:${item.sourceRef.id}`;
type DiscoveryError = 'discoveryDenied' | 'verificationFailed' | 'searchFailed' | 'connectFailed' | 'openWorldFailed';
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
  const prevSourceRef = useRef(sourceRef);
  async function read(append = false) {
    if (pending.current || !transportConnected) return;
    pending.current = true;
    const current = generation.current;
    setLoading(true); setError(null);
    try {
      let result: Page;
      if (sourceRef) {
        const next = await client.listCharacters({ sourceRef });
        if (current !== generation.current) return;
        result = { nextCursor: '', pages: 1, inventoryKey, items: next.items };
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
          items.push(...next.items);
          nextCursor = next.nextCursor;
          pages++;
          if (!nextCursor) break;
        }
        result = { nextCursor, pages, inventoryKey, items: [...new Map(items.map(item => [characterKey(item), item])).values()] };
      }
      if (!sourceRef) cache.set(query, result);
      setPage(result);
    } catch (error) {
      if (current === generation.current) {
        setError(discoveryFailure(error, sourceRef ? 'verificationFailed' : 'searchFailed'));
      }
    } finally {
      if (current === generation.current) { pending.current = false; setLoading(false); }
    }
  }
  useEffect(() => {
    if (!transportConnected) {
      generation.current++; pending.current = false; setConnecting(false); setLoading(false);
      return;
    }
    const sourceRefChanged = prevSourceRef.current !== sourceRef;
    prevSourceRef.current = sourceRef;
    generation.current++; pending.current = false; setConnecting(false); setLoading(false); setError(null); setInput(query);
    const cached = sourceRef ? undefined : cache.get(query);
    setPage(prev => (sourceRef ? (sourceRefChanged ? null : prev) : cached ?? null));
    if (!cached || cached.inventoryKey !== inventoryKey) void read();
    return () => { generation.current++; pending.current = false; };
  }, [query, sourceRef, client, cache, selectedKey, inventoryKey, transportConnected]);
  const selected = sourceRef ? page?.items[0] : page?.items.find(item => characterKey(item) === selectedKey);
  async function connect(item: NimiAppCharacterSource) {
    if (pending.current || !transportConnected) return;
    if (item.existingPartner) {
      onPartner(item.existingPartner);
      return;
    }
    pending.current = true; setConnecting(true); setError(null);
    const current = generation.current;
    try {
      const result = await client.connectCharacter({ sourceRef: item.sourceRef, requestId: createNimiClientId('zhiyu-character') });
      if (current !== generation.current) return;
      if (page) {
        const updated = { ...page, items: page.items.map(value => characterKey(value) === characterKey(item) ? { ...value, existingPartner: result.partner } : value) };
        if (!sourceRef) cache.set(query, updated);
        setPage(updated);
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
      <h2>{selected?.displayName ?? copy.discover}</h2>
      <p>{copy.discoverDescription}</p>
    </header>
    {error && <div role="alert" className="zhiyu-discovery__notice">{copy[error]} <Button tone="ghost" size="sm" disabled={!transportConnected || loading || connecting} onClick={() => void read()}>{copy.reload}</Button></div>}
    {selected ? <div className="zhiyu-discovery__detail">
      <div className="zhiyu-discovery__identity">{selected.avatarUrl && <img src={selected.avatarUrl} alt="" referrerPolicy="no-referrer" />}<div><p>{copy.fromWorld(selected.worldName)}</p>{selected.existingPartner && <p>{copy.existing}</p>}</div></div>
      <p className="whitespace-pre-wrap">{selected.summary}</p>
      {selected.disposition && <div><h3>{copy.personality}</h3><p className="whitespace-pre-wrap">{selected.disposition}</p></div>}
      {selected.traits.length > 0 && <div><h3>{copy.traits}</h3><p>{selected.traits.join(' · ')}</p></div>}
      {selected.topics.length > 0 && <div><h3>{copy.topics}</h3><p>{selected.topics.join(' · ')}</p></div>}
      <div className="zhiyu-discovery__actions"><Button disabled={!transportConnected || loading || connecting || (!selected.connectable && !selected.existingPartner)} onClick={() => void connect(selected)}>{connecting ? copy.connecting : selected.existingPartner ? copy.continueChat : copy.becomeCompanions}</Button>
      {openWorld && <Button tone="secondary" disabled={!transportConnected || connecting} trailingIcon={<ArrowUpRight size={16} />} onClick={() => void openWorld(selected.sourceRef.worldId).catch(() => setError('openWorldFailed'))}>{copy.openWorld}</Button>}</div>
      {!selected.connectable && !selected.existingPartner && <p role="status">{copy.cannotConnect}</p>}
    </div> : sourceRef ? (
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
        {item.avatarUrl ? <img src={item.avatarUrl} alt="" referrerPolicy="no-referrer" /> : <span className="zhiyu-discovery__initial" aria-hidden="true">{Array.from(item.displayName)[0]}</span>}
        <span className="zhiyu-discovery__row-copy"><strong>{item.displayName}</strong><span>{item.worldName}{item.existingPartner ? ` · ${copy.existing}` : ''}</span><span className="zhiyu-discovery__summary">{item.summary}</span></span>
      </button>)}</div>
      {!(error && !page) && <div className="zhiyu-discovery__actions">{page?.nextCursor && <Button tone="secondary" disabled={!transportConnected || loading} onClick={() => void read(true)}>{loading ? copy.loading : copy.moreCharacters}</Button>}<Button tone="ghost" disabled={!transportConnected || loading} onClick={() => void read()}>{copy.refresh}</Button></div>}
    </>}
  </section>;
}
