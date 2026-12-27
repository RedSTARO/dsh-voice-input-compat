import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { providerFor, localVoiceActions, voicePreferences } from '../src/flow.js';
import { followVoice, localVoiceText } from '../src/plugin.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const officialPackage = '@deepseek-ai/dsh-experimental-client-ui-voice-input';
const activity = 'conversation.input.activity';
const catalog = {
  providers: [{ id: 'sensevoice-local', name: 'SenseVoice', location: 'host-local', languages: ['auto', 'zh', 'en'], preparation: { phase: 'standby' } }],
  selection: { providerId: 'sensevoice-local', language: 'zh' }, maxDurationSeconds: 2, maxAudioBytes: 65536,
};
const ready = { connected: true, catalog };
const request = { providerId: 'sensevoice-local', language: 'zh', audioBase64: 'test' };
const voice = { ok: true, value: { text: '你好' } };

function staleHost() {
  const cloud = { id: 'deepseek-asr', location: 'cloud', preparation: { phase: 'ready' }, languages: ['auto', 'fr'] };
  const state = { calls: [], listeners: new Set(), readiness: { connected: true, catalog: {
    ...catalog, providers: [cloud, ...catalog.providers], selection: { mode: 'auto', providerId: cloud.id, language: 'fr' },
  } } };
  state.actions = {
    hooks: { speechReadiness: {
      getSnapshot: () => state.readiness,
      subscribe(fn) { state.listeners.add(fn); return () => state.listeners.delete(fn); },
    } },
    configure() { throw Error('HMR transactions cannot be nested'); },
    async transcribe(input, signal) { state.calls.push({ input, signal }); return state.result ?? voice; },
  };
  return state;
}

test('composer, settings and activation share a local-only catalog without re-entering HMR', async () => {
  const host = staleHost(), prefs = voicePreferences();
  const settings = localVoiceActions(host.actions, prefs);
  const composer = localVoiceActions(host.actions, prefs);
  const activation = localVoiceActions(host.actions, prefs);
  const source = composer.hooks.speechReadiness;
  const initial = source.getSnapshot();
  assert.equal(initial, source.getSnapshot());
  assert.deepEqual(initial.catalog.providers, catalog.providers);
  assert.deepEqual(initial.catalog.selection, { mode: 'explicit', providerId: 'sensevoice-local', language: 'auto' });
  assert.equal(initial.catalog.maxDurationSeconds, catalog.maxDurationSeconds);
  assert.equal(initial.catalog.maxAudioBytes, catalog.maxAudioBytes);
  let changes = 0;
  const off = source.subscribe(() => changes++);
  await settings.configure({ providerId: 'auto' });
  assert.deepEqual(source.getSnapshot().catalog.selection, { mode: 'auto', providerId: 'sensevoice-local', language: 'auto' });
  await settings.configure({ providerId: 'sensevoice-local', language: 'zh' });
  assert.equal(source.getSnapshot().catalog.selection.language, 'zh');
  assert.deepEqual(activation.hooks.speechReadiness.getSnapshot(), source.getSnapshot());
  assert.equal(changes, 2);
  off(); assert.equal(host.listeners.size, 0);
  await assert.rejects(settings.configure({ providerId: 'deepseek-asr' }));
  await assert.rejects(settings.configure({ language: 'fr' }));
  const signal = new AbortController().signal;
  assert.equal(await composer.transcribe(request, signal), voice);
  assert.deepEqual(host.calls, [{ input: request, signal }]);
  assert.equal(host.calls[0].signal, signal);
  assert.equal(host.readiness.catalog.selection.providerId, 'deepseek-asr');
  assert.equal(host.readiness.catalog.providers.length, 2);
});

test('reject cancelled, missing, disconnected, unprepared, spoofed or stale cloud requests', async () => {
  const host = staleHost();
  const composer = localVoiceActions(host.actions, voicePreferences());
  const signal = new AbortController().signal;
  assert.equal((await composer.transcribe(request, AbortSignal.abort())).ok, false);
  for (const providerId of [undefined, 'auto', 'deepseek-asr']) {
    assert.equal((await composer.transcribe({ ...request, providerId }, signal)).ok, false);
  }
  for (const snapshot of [{ ...ready, connected: false }, { connected: true, catalog: null },
    ...[[], [{ ...catalog.providers[0], location: 'cloud' }], [{ ...catalog.providers[0], id: 'other-local' }],
      ...['unprepared', 'failed', 'unavailable', 'checking', 'loading'].map(phase => [{ ...catalog.providers[0], preparation: { phase } }])]
      .map(providers => ({ connected: true, catalog: { ...catalog, providers } }))]) {
    host.readiness = snapshot;
    assert.equal(providerFor(composer.hooks.speechReadiness.getSnapshot()), null);
    assert.equal((await composer.transcribe(request, signal)).ok, false);
  }
  assert.deepEqual(host.calls, []);
});

test('only ready, standby or waking SenseVoice can transcribe, including in automatic mode', async () => {
  const host = staleHost();
  const actions = localVoiceActions(host.actions, voicePreferences());
  await actions.configure({ providerId: 'auto' });
  for (const phase of ['ready', 'standby', 'waking']) {
    const local = { ...catalog.providers[0], preparation: { phase } };
    host.readiness = { ...ready, catalog: { ...catalog, providers: [local] } };
    const snapshot = actions.hooks.speechReadiness.getSnapshot();
    assert.equal(providerFor(snapshot), local);
    assert.equal(await actions.transcribe({ ...request, providerId: snapshot.catalog.selection.providerId }, new AbortController().signal), voice);
  }
  assert.deepEqual(host.calls.map(({ input }) => input.providerId), Array(3).fill('sensevoice-local'));
});

test('cloud failures never offer account or provider actions; preserve other official feedback', async () => {
  const host = staleHost();
  const composer = localVoiceActions(host.actions, voicePreferences());
  const signal = new AbortController().signal;
  for (const code of ['sign-in-required', 'api-key-invalid', 'quota-exceeded', 'service-unavailable']) {
    host.result = { ok: false, error: { code: 'speech/transcription-failed', details: { code } } };
    const failure = await composer.transcribe(request, signal);
    assert.equal(failure.error.details.code, 'service-error');
  }
  assert.equal(host.calls.length, 4);
  for (const code of ['invalid-audio', 'timeout', 'rate-limited']) {
    host.result = { ok: false, error: { code: 'speech/transcription-failed', details: { code } } };
    assert.equal(await composer.transcribe(request, signal), host.result);
  }
});

test('the inline HTTPS hint applies only to unavailable capture in an insecure context', () => {
  const original = key => `official:${key}`, tr = key => `local:${key}`;
  for (const secure of [true, false]) {
    const t = localVoiceText(original, tr, secure);
    for (const key of ['start', 'requesting', 'recording', 'stop', 'cancel', 'retryRecording', 'permission', 'deviceMissing', 'interrupted']) {
      assert.equal(t(key), original(key));
    }
    assert.equal(t('unavailable'), secure ? original('unavailable') : tr('https'));
    assert.equal(t('failure.service-error'), tr('service'));
    assert.equal(t('providerAuto'), tr('autoLocal'));
    assert.equal(t('selection.autoHelp'), tr('autoHelp'));
  }
});

test('follow the exact official slot across enable/disable cycles; preserve unrelated entries', () => {
  const entries = new Set(), listeners = new Set();
  const slots = {
    inject: (_, init) => init(), entries: () => [...entries],
    subscribe(_, fn) { listeners.add(fn); return () => listeners.delete(fn); },
    register(options) { entries.add(options); return () => entries.delete(options); },
  };
  const changed = () => listeners.forEach(fn => fn());
  const host = staleHost();
  const official = { module: officialPackage, locale: 'voice-input',
    options: {}, inject() { return host.actions; }, component() {} };
  entries.add({ ...official, module: 'unrelated' });
  const unload = followVoice(slots, activity, undefined, voicePreferences(), () => null);
  assert.equal(entries.size, 1);
  entries.add(official); changed(); changed();
  assert.equal(entries.size, 4);
  const [active, blocked] = [...entries].filter(item => item.priority < 0).sort((a, b) => a.priority - b.priority);
  assert.equal(active.inject().hooks.speechReadiness.getSnapshot().catalog.selection.providerId, 'sensevoice-local');
  assert.equal(blocked.inject, undefined);
  assert.match(blocked.registrant, /local-guard/);
  entries.delete(official); changed(); assert.equal(entries.size, 1);
  entries.add(official); changed(); unload();
  assert.equal(entries.size, 2); assert.ok(entries.has(official));
  assert.equal(listeners.size, 0);
});

// Exercise the installed Client factories only up to slot registration. No
// rendering, browser, microphone, network, profile or Settings service needed.
function loadClient(js) {
  let registration;
  const loader = { load(value) { registration = value; } };
  runInNewContext(js, { window: { __ModuleLoader__: loader }, AbortController }, { timeout: 1000 });
  return registration.factory(id => {
    if (id === '@deepseek-ai/dsh-client-store') return {
      createSnapshotStore(value) {
        return { getSnapshot: () => value, set(next) { value = next; } };
      },
    };
    return {};
  });
}

test('the built client keeps the installed DSH recording factory and device actions on all three slots',
  { skip: !process.env.DSH_INSTALL_DIR }, async t => {
    const require = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
    const vendor = loadClient(await readFile(require.resolve(`${officialPackage}/client`), 'utf8'));
    const compat = loadClient(await read('client.js'));
    const noop = () => {};
    const entries = [];
    const ctx = {
      remote: {
        $mount: () => noop,
        $stream: () => ({ async *[Symbol.asyncIterator]() {}, dispose: noop }),
      },
      inject(names, init) {
        if (names.includes('remote.speech')) init(ctx);
        return { dispose: noop };
      },
      locale: { register: () => noop, bind: () => noop },
      effect(init) { t.after(init()); },
      slots: {
        inject(_, init) { t.after(init()); },
        entries: name => entries.filter(entry => entry.options.name === name),
        subscribe: () => noop,
        register(options, component) {
          const entry = { module: officialPackage, options, component, locale: options.locale, inject: options.inject };
          entries.push(entry);
          return () => entries.splice(entries.indexOf(entry), 1);
        },
      },
    };
    t.after(await vendor.apply(ctx));
    assert.deepEqual(entries.map(entry => entry.options.name), [activity, 'plugins.bundle.config', 'plugins.bundle.activation']);
    compat.apply(ctx);
    for (const name of [activity, 'plugins.bundle.config', 'plugins.bundle.activation']) {
      const matches = ctx.slots.entries(name).sort((a, b) => (a.options.priority ?? 0) - (b.options.priority ?? 0));
      assert.equal(matches.length, 3);
      const [active, guard, official] = matches;
      assert.equal(active.options.key, official.options.key);
      assert.match(guard.options.registrant, /local-guard/);
      assert.equal(guard.inject, undefined);
      if (name === 'plugins.bundle.activation') assert.equal(active.component, official.component);
      const restricted = active.inject(), original = official.inject();
      for (const action of ['createRecording', 'selectMicrophone', 'prepare', 'cancelPreparation', 'openSettings']) {
        assert.equal(typeof original[action], 'function');
        assert.equal(restricted[action], original[action]);
      }
      assert.equal(restricted.hooks.microphoneDevice, original.hooks.microphoneDevice);
      assert.notEqual(restricted.transcribe, original.transcribe);
      assert.notEqual(restricted.configure, original.configure);
      assert.notEqual(restricted.hooks.speechReadiness, original.hooks.speechReadiness);
      const capture = restricted.createRecording();
      await assert.rejects(capture.start(), { name: 'RecordingError', kind: 'unavailable' });
      await capture.dispose();
    }
  });

test('the installed DSH composer disables cloud speech and restricts automatic selection', { skip: !process.env.DSH_INSTALL_DIR }, () => {
  const require = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
  const { composeEntries, loadOverlayPatches } = require('@deepseek-ai/dsh-app-boot');
  const base = require.resolve('@deepseek-ai/dsh-experimental-voice-input-bundle/cordis.patch.yml');
  const patch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url));
  const rows = composeEntries([loadOverlayPatches('dsh', base), loadOverlayPatches('dsh', patch)]);
  const row = id => rows.find(item => item.id === id);
  assert.equal(row('speech-to-text-deepseek').disabled, true);
  assert.equal(row('speech-to-text').config.defaultProvider, 'sensevoice-local');
  assert.deepEqual(row('speech-to-text').config.autoOrder, ['sensevoice-local']);
  assert.ok(row('speech-to-text-sensevoice').config.dataRoot);
  assert.ok(!row('speech-to-text-sensevoice').disabled);
});

test('ship matching translations, only the official recorder, and no bridge, picker or overlay', async () => {
  const manifest = JSON.parse(await read('package.json'));
  const en = JSON.parse(await read('locale/en.json')), zh = JSON.parse(await read('locale/zh.json'));
  assert.deepEqual(Object.keys(en.ui).sort(), Object.keys(zh.ui).sort());
  const js = await read('client.js');
  assert.ok(js.includes(JSON.stringify({ en: en.ui, zh: zh.ui })));
  assert.ok(js.includes(`id: ${JSON.stringify(manifest.name)}`));
  assert.match(js, /VoiceInput => props => official\(VoiceInput, props\)/);
  assert.doesNotMatch(js, /require\(['"]@deepseek-ai|\.submit\(|\.setDraft\(|fetch\(|localStorage|^import |speech\.configure/m);
  assert.doesNotMatch(js, /createRecording|MediaRecorder|AudioContext|getUserMedia|mediaDevices|createVoiceFlow|captureMode|openMic|WaveWriter/);
  assert.doesNotMatch(js, /Dialog|Portal|aria-modal|aria-haspopup|\b(?:dialog|file|button)\b|vic-|\.css|audio\/\*/i);
  const published = [js, manifest.description, JSON.stringify({ en, zh }), await read('README.md')].join('\n');
  assert.doesNotMatch(published, /remoteDshRecorder|nativeMicrophone|:\/\/flags|unsafely-treat|选择音频|系统录音|choose audio|system recorder/i);
  assert.equal(manifest.dependencies, undefined);
});
