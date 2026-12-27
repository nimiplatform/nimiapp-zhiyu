import { useEffect, useRef, useState } from 'react';
import { Button } from '@nimiplatform/kit/ui';
import type { NimiAppCharacterSource } from '@nimiplatform/sdk/app';
import { useZhiyuCopy } from '../../production/locale.js';

// Older SDKs omit publicMedia altogether. Never derive a rendition or
// reconstruct a URL from a character, an avatar or an existing companion.
function rendition(value: unknown, audio = false): value is string {
  if (typeof value !== 'string' || !value.startsWith('https://') || value.includes('?') || value.includes('#')) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.pathname.endsWith('/original.bin')
      && (!audio || url.pathname.endsWith('/audio-preview.mp3'));
  } catch { return false; }
}

export function DiscoveryAvatar({ item, onFailure }: {item: NimiAppCharacterSource; onFailure?: () => void}) {
  const [unavailable, setUnavailable] = useState<string>();
  const src = item.avatarUrl;
  if (!src || src === unavailable) {
    return <span className="zhiyu-discovery__initial" aria-hidden="true">{Array.from(item.displayName)[0]}</span>;
  }
  return <img src={src} alt="" referrerPolicy="no-referrer" onError={() => { setUnavailable(src); onFailure?.(); }}/>;
}

// @nimi-authority: rule.nimi.zhiyu.local-partner-surface.character-discovery
export function CharacterPublicMedia({ item, busy, reload }: { item: NimiAppCharacterSource; busy: boolean; reload: () => void }) {
  const { copy } = useZhiyuCopy();
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [failed, setFailed] = useState<readonly string[]>([]);
  const audio = useRef<HTMLAudioElement>(null);
  const failedToLoad = (src: string) => setFailed(previous => previous.includes(src) ? previous : [...previous, src]);
  const media = 'publicMedia' in item ? item.publicMedia : undefined;
  const sample = media && typeof media === 'object' && 'voicePreviewUrl' in media ? media.voicePreviewUrl : null;
  const voice = rendition(sample, true) ? sample : null;
  useEffect(() => {
    const element = audio.current;
    return () => { if (element && !element.paused) element.pause(); };
  }, [voice]);
  const identity = <div className="zhiyu-discovery__identity">
    <DiscoveryAvatar item={item} onFailure={() => setAvatarFailed(true)}/>
    <div><p>{copy.fromWorld(item.worldName)}</p>{item.existingPartner && <p>{copy.existing}</p>}</div>
  </div>;
  if (item.sourceRef.kind !== 'personaCharacter' || !media || typeof media !== 'object') return identity;
  const cover = 'profileCoverUrl' in media ? media.profileCoverUrl : null;
  const portrait = 'portraitUrl' in media ? media.portraitUrl : null;
  const refs: readonly unknown[] = 'referenceImageUrls' in media && Array.isArray(media.referenceImageUrls) ? media.referenceImageUrls.slice(0, 12) : [];
  const gallery = [portrait, ...refs].flatMap((href, i) => rendition(href) && !failed.includes(href)
    ? [{ href, label: i === 0 ? copy.publicPortrait : copy.publicReference + ' ' + i }] : []);
  const unavailable = avatarFailed || ('hasUnavailableMedia' in media && media.hasUnavailableMedia === true) || failed.length > 0
    || [cover, portrait, ...refs].some(href => href != null && !rendition(href)) || (sample != null && !voice);
  const canShowCover = rendition(cover) && !failed.includes(cover);
  const canPlay = voice && !failed.includes(voice);
  const imageFailure = avatarFailed || failed.some(src => src !== voice);
  const voiceFailure = !!voice && failed.includes(voice);
  const message = imageFailure && !voiceFailure ? copy.imagesFailed : voiceFailure && !imageFailure ? copy.audioFailed : copy.publicMediaMissing;
  if (!canShowCover && !canPlay && gallery.length === 0 && !unavailable) return identity;
  return <div className="zhiyu-discovery__media">
    {identity}
    {canShowCover && <img className="zhiyu-discovery__cover" src={cover} referrerPolicy="no-referrer" alt={copy.publicCover} onError={() => failedToLoad(cover)} />}
    {canPlay && <div className="zhiyu-discovery__voice">
      <div><h3>{copy.publicVoice}</h3><p>{copy.publicVoiceHint}</p></div>
      <audio ref={audio} src={voice} preload="metadata" controls controlsList="nodownload" aria-label={copy.publicVoice} onError={() => failedToLoad(voice)} />
    </div>}
    {!!gallery.length && <div className="zhiyu-discovery__gallery">{gallery.map(({ href, label }) =>
      <img key={label} loading="lazy" alt={label} referrerPolicy="no-referrer" src={href} onError={() => failedToLoad(href)} />)}</div>}
    {unavailable && <div className="zhiyu-discovery__unavailable" role="status">
      <p>{message}</p>
      <Button tone="secondary" size="sm" disabled={busy} onClick={reload}>{copy.retryMedia}</Button>
    </div>}
  </div>;
}
