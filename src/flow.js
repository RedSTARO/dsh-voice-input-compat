export const LOCAL_ID = 'sensevoice-local';

function localProvider(catalog) {
  return catalog?.providers.find(item => item.id === LOCAL_ID && item.location === 'host-local');
}

export function providerFor({ connected, catalog }) {
  if (!connected || !catalog) return null;
  const provider = localProvider(catalog);
  return ['ready', 'standby', 'waking'].includes(provider?.preparation.phase) ? provider : null;
}

function localFailure() {
  return { ok: false, error: { code: 'speech/transcription-failed', details: { code: 'service-error' } } };
}

// One preference per page, shared by all official voice surfaces. Do not
// write Host settings (which can re-enter HMR) or expose a stale cloud selection.
export function localVoiceActions(actions, preferences) {
  const source = actions.hooks.speechReadiness;
  let previous, previousPrefs, current;
  const getSnapshot = () => {
    const raw = source.getSnapshot(), prefs = preferences.getSnapshot();
    if (previous === raw && previousPrefs === prefs) return current;
    previous = raw; previousPrefs = prefs;
    const provider = localProvider(raw.catalog);
    const language = prefs.language ?? raw.catalog?.selection.language;
    current = !raw.catalog ? raw : { ...raw, catalog: {
      ...raw.catalog, providers: provider ? [provider] : [],
      selection: { providerId: LOCAL_ID, mode: prefs.mode,
        language: provider?.languages.includes(language) ? language : 'auto' },
    } };
    return current;
  };
  return {
    ...actions,
    hooks: { ...actions.hooks, speechReadiness: {
      getSnapshot,
      subscribe(fn) {
        const fromHost = source.subscribe(fn), fromPage = preferences.subscribe(fn);
        return () => { fromHost(); fromPage(); };
      },
    } },
    configure: async patch => {
      if (patch.providerId !== undefined && !['auto', LOCAL_ID].includes(patch.providerId)) throw new Error('service');
      const provider = localProvider(getSnapshot().catalog);
      if (patch.language !== undefined && !provider?.languages.includes(patch.language)) throw new Error('service');
      preferences.set(patch);
    },
    transcribe: async (request, signal) => {
      if (!providerFor(getSnapshot()) || request.providerId !== LOCAL_ID || signal.aborted) return localFailure();
      const result = await actions.transcribe({ ...request, providerId: LOCAL_ID }, signal);
      // These codes would offer cloud sign-in, billing or a provider switch in VoiceInput.
      if (!result.ok && ['sign-in-required', 'api-key-invalid', 'quota-exceeded', 'service-unavailable'].includes(result.error?.details?.code)) {
        return localFailure();
      }
      return result;
    },
  };
}

export function voicePreferences() {
  let value = { mode: 'explicit' };
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set({ providerId, language }) {
      value = {
        mode: providerId === undefined ? value.mode : providerId === 'auto' ? 'auto' : 'explicit',
        language: language ?? value.language,
      };
      for (const notify of listeners) notify();
    },
  };
}
