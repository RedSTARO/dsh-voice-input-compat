export const ACCEL_ID = 'local-voice-input-compat-sensevoice-vulkan';
export const ACCEL_NAME = 'SenseVoiceSmall (Vulkan GPU)';
// The host registers exactly one pinned worker. Keep the original route ID
// and allow only its known labels, never a generic 'host-local' provider.
const workerNames = new Set([ACCEL_NAME, 'Local ASR (Metal GPU)', 'Local ASR (CUDA GPU)',
  'Local ASR (DirectML)', 'Local ASR (offline CPU)']);

function localProvider(catalog) {
  // The remote pins by id alone. Do not dispatch if that id is ambiguous.
  if (!Array.isArray(catalog?.providers)) return;
  const matches = catalog.providers.filter(item => item?.id === ACCEL_ID);
  const provider = matches[0];
  if (matches.length === 1 && workerNames.has(provider.name) && provider.location === 'host-local'
      && Array.isArray(provider.languages) && provider.languages.includes('auto')
      && provider.preparation?.phase === 'ready') return provider;
}

export function providerFor({ connected, catalog }) {
  if (!connected || !catalog) return null;
  return localProvider(catalog) ?? null;
}

function localFailure(code = 'service-error') {
  return { ok: false, error: { code: 'speech/transcription-failed', details: { code } } };
}

// One preference per page, shared by all official voice surfaces. Do not
// write Host settings (which can re-enter HMR) or expose a stale cloud selection.
export function localVoiceActions(actions, preferences, isCurrent = () => true) {
  const source = actions.hooks.speechReadiness;
  let previous, previousPrefs, current;
  const getSnapshot = () => {
    const raw = source.getSnapshot(), prefs = preferences.getSnapshot();
    if (previous === raw && previousPrefs === prefs) return current;
    previous = raw; previousPrefs = prefs;
    const provider = localProvider(raw.catalog);
    const language = prefs.language ?? raw.catalog?.selection?.language;
    current = !raw.catalog ? raw : { ...raw, catalog: {
      ...raw.catalog, providers: provider ? [provider] : [],
      selection: { providerId: ACCEL_ID, mode: prefs.mode,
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
      if (!isCurrent()) throw new Error('service');
      if (patch.providerId !== undefined && !['auto', ACCEL_ID].includes(patch.providerId)) throw new Error('service');
      const provider = localProvider(getSnapshot().catalog);
      if (patch.language !== undefined && !provider?.languages.includes(patch.language)) throw new Error('service');
      preferences.set(patch);
    },
    transcribe: async (request, signal) => {
      if (!isCurrent() || request?.providerId !== ACCEL_ID || signal?.aborted !== false) return localFailure();
      const provider = providerFor(getSnapshot());
      if (!provider?.languages.includes(request.language ?? 'auto')) return localFailure();
      let result;
      try { result = await actions.transcribe({ ...request, providerId: ACCEL_ID }, signal); }
      catch { return localFailure(); }
      if (!isCurrent() || signal.aborted || providerFor(getSnapshot())?.name !== provider.name) return localFailure();
      if (!result?.ok && result?.error?.code === 'speech/invalid-audio') return localFailure('invalid-audio');
      // Unclassified errors and provider switching guidance are not actionable here.
      if (!result?.ok && (result?.error?.code !== 'speech/transcription-failed'
        || !['invalid-audio', 'timeout', 'rate-limited'].includes(result.error?.details?.code))) {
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
