import { useLayoutEffect, useRef, type SyntheticEvent } from 'react';
import type { LocalAppConversationPlayback } from '@nimiplatform/kit/features/chat/runtime';

// Only the local player and the audio elements rendered in this conversation
// participate. A preview never cancels a Runtime turn or a synthesis Job.
export function useSamplePlayback(scope: string, playback: LocalAppConversationPlayback) {
  const current = useRef<HTMLAudioElement | null>(null);
  useLayoutEffect(() => () => {
    const audio = current.current;
    current.current = null;
    if (audio && !audio.paused) audio.pause();
  }, [scope]);
  useLayoutEffect(() => {
    if (playback.state.status !== 'playing') return;
    const audio = current.current;
    if (audio && !audio.paused) audio.pause();
  }, [playback.state.status, playback.state.messageId]);

  return {
    onPlayCapture(event: SyntheticEvent) {
      const audio = event.target;
      if (!(audio instanceof HTMLAudioElement) || audio.paused) return;
      const prior = current.current;
      if (prior && prior !== audio && !prior.paused) prior.pause();
      current.current = audio;
      if (playback.state.status === 'playing') playback.pause();
      if (playback.state.status === 'preparing') playback.stop();
    },
    onPauseCapture(event: SyntheticEvent) {
      if (event.target === current.current) current.current = null;
    },
  };
}
