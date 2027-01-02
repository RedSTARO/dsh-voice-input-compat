import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { apply } from '../index.js';
import { ACCEL_ID, ACCEL_NAME, providerFor, localVoiceActions, voicePreferences } from '../src/flow.js';
import { followVoice, localVoiceText } from '../src/plugin.js';

const read = async path => (await readFile(new URL(`../${path}`, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const withDsh = process.env.DSH_INSTALL_DIR && (!/\.asar[\\/]/.test(process.env.DSH_INSTALL_DIR) || process.versions.electron);
const officialPackage = '@deepseek-ai/dsh-experimental-client-ui-voice-input';
const activity = 'conversation.input.activity';
const catalog = {
  providers: [{ id: ACCEL_ID, name: ACCEL_NAME, location: 'host-local', languages: ['auto', 'zh', 'en'], preparation: { phase: 'ready' } }],
  selection: { providerId: ACCEL_ID, language: 'zh' }, maxDurationSeconds: 2, maxAudioBytes: 65536,
};
const ready = { connected: true, catalog };
const request = { providerId: ACCEL_ID, language: 'zh', audioBase64: 'test' };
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
  assert.deepEqual(initial.catalog.selection, { mode: 'explicit', providerId: ACCEL_ID, language: 'auto' });
  assert.equal(initial.catalog.maxDurationSeconds, catalog.maxDurationSeconds);
  assert.equal(initial.catalog.maxAudioBytes, catalog.maxAudioBytes);
  let changes = 0;
  const off = source.subscribe(() => changes++);
  await settings.configure({ providerId: 'auto' });
  assert.deepEqual(source.getSnapshot().catalog.selection, { mode: 'auto', providerId: ACCEL_ID, language: 'auto' });
  await settings.configure({ providerId: ACCEL_ID, language: 'zh' });
  assert.equal(source.getSnapshot().catalog.selection.language, 'zh');
  assert.deepEqual(activation.hooks.speechReadiness.getSnapshot(), source.getSnapshot());
  assert.equal(changes, 2);
  off(); assert.equal(host.listeners.size, 0);
  await assert.rejects(settings.configure({ providerId: 'deepseek-asr' }));
  await assert.rejects(settings.configure({ providerId: 'sensevoice-local' }));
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
  for (const providerId of [undefined, 'auto', 'deepseek-asr', 'sensevoice-local']) {
    assert.equal((await composer.transcribe({ ...request, providerId }, signal)).ok, false);
  }
  for (const snapshot of [{ ...ready, connected: false }, { connected: true, catalog: null },
    ...[null, [], [null], [{ ...catalog.providers[0], location: 'cloud' }], [{ ...catalog.providers[0], id: 'other-local' }],
      [{ ...catalog.providers[0], location: 'cloud' }, ...catalog.providers],
      [{ ...catalog.providers[0], preparation: null }], [{ ...catalog.providers[0], languages: null }],
      ...['unprepared', 'failed', 'unavailable', 'checking', 'loading', 'standby', 'waking'].map(phase => [{ ...catalog.providers[0], preparation: { phase } }])]
      .map(providers => ({ connected: true, catalog: { ...catalog, providers } }))]) {
    host.readiness = snapshot;
    assert.equal(providerFor(composer.hooks.speechReadiness.getSnapshot()), null);
    assert.equal((await composer.transcribe(request, signal)).ok, false);
  }
  assert.deepEqual(host.calls, []);
});

test('automatic mode accepts only the ready GPU provider for every supported language', async () => {
  const host = staleHost();
  const actions = localVoiceActions(host.actions, voicePreferences());
  await actions.configure({ providerId: 'auto' });
  for (const language of ['auto', 'zh', 'en']) {
    const local = catalog.providers[0];
    host.readiness = { ...ready, catalog: { ...catalog, providers: [local] } };
    const snapshot = actions.hooks.speechReadiness.getSnapshot();
    assert.equal(providerFor(snapshot), local);
    assert.equal(await actions.transcribe({ ...request, language, providerId: snapshot.catalog.selection.providerId }, new AbortController().signal), voice);
  }
  assert.deepEqual(host.calls.map(({ input }) => input.providerId), Array(3).fill(ACCEL_ID));
  assert.deepEqual(host.calls.map(({ input }) => input.language), ['auto', 'zh', 'en']);
});

test('portable workers keep the pinned ID; duplicate IDs, changes during transcription and unknown names fail closed', async () => {
  const host = staleHost();
  const actions = localVoiceActions(host.actions, voicePreferences());
  const signal = new AbortController().signal;
  const select = providers => { host.readiness = { ...ready, catalog: { ...catalog, providers } }; };
  await actions.configure({ providerId: 'auto' });
  for (const name of ['Local ASR (offline CPU)', 'Local ASR (Metal GPU)', 'Local ASR (CUDA GPU)', 'Local ASR (DirectML)']) {
    const local = { ...catalog.providers[0], name };
    select([local]);
    assert.equal(await actions.transcribe(request, signal), voice);
    const pending = actions.transcribe(request, signal);
    select(catalog.providers);
    assert.equal((await pending).ok, false);
    for (const providers of [[local, ...catalog.providers], [{ ...local, name: 'Other offline worker' }],
      [{ ...local, id: 'sensevoice-local' }], [{ ...local, location: 'cloud' }]]) {
      select(providers);
      assert.equal((await actions.transcribe(request, signal)).ok, false);
    }
  }
  assert.deepEqual(host.calls.map(({ input }) => input.providerId), Array(8).fill(ACCEL_ID));
});

test('a removed, mismatched or duplicated GPU never sends a recording even in automatic mode', async () => {
  const host = staleHost();
  const actions = localVoiceActions(host.actions, voicePreferences());
  await actions.configure({ providerId: 'auto' });
  const gpu = catalog.providers[0];
  const signal = new AbortController().signal;
  const cpu = { ...gpu, id: 'sensevoice-local' }, cloud = { ...gpu, id: 'deepseek-asr', location: 'cloud' };
  for (const extra of [[], [gpu, gpu], [{ ...gpu, name: 'other' }], [{ ...gpu, languages: ['auto', 'en'] }]]) {
    host.readiness = { ...ready, catalog: { ...catalog, providers: [cpu, cloud, ...extra] } };
    assert.equal((await actions.transcribe(request, signal)).ok, false);
  }
  assert.deepEqual(host.calls, []);
  host.readiness = ready;
  assert.equal(await actions.transcribe(request, signal), voice);
  assert.equal(host.calls.length, 1);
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
  host.result = { ok: false, error: { code: 'speech/invalid-audio' } };
  assert.equal((await composer.transcribe(request, signal)).error.details.code, 'invalid-audio');
  host.actions.transcribe = async () => { throw Error('private'); };
  assert.equal((await composer.transcribe(request, signal)).error.details.code, 'service-error');
});

test('the inline HTTPS hint applies only to unavailable capture in an insecure context', () => {
  const original = key => `official:${key}`, tr = key => `local:${key}`;
  for (const secure of [true, false]) {
    const t = localVoiceText(original, tr, secure);
    for (const key of ['requesting', 'recording', 'stop', 'cancel', 'retryRecording', 'permission', 'deviceMissing', 'interrupted']) {
      assert.equal(t(key), original(key));
    }
    assert.equal(t('start'), tr('startLocal'));
    assert.equal(t('local'), tr('localOnly'));
    assert.equal(t('unavailable'), secure ? original('unavailable') : tr('https'));
    assert.equal(t('setupPrompt.unavailableBody'), secure ? tr('notReady') : original('setupPrompt.unavailableBody'));
    assert.equal(t('failure.service-error'), tr('service'));
    assert.equal(t('providerAuto'), tr('autoLocal'));
    assert.equal(t('selection.autoHelp'), tr('autoHelp'));
  }
});

test('follow the exact official slot across enable/disable cycles; preserve unrelated entries', async () => {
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
  const actions = active.inject(), signal = new AbortController().signal;
  assert.equal(actions.hooks.speechReadiness.getSnapshot().catalog.selection.providerId, ACCEL_ID);
  assert.equal(blocked.inject, undefined);
  assert.match(blocked.registrant, /local-guard/);
  const pending = actions.transcribe(request, signal);
  entries.delete(official);
  // Before DSH's batched notification: drop the old result and refuse a new request.
  assert.equal((await pending).ok, false);
  assert.equal((await actions.transcribe(request, signal)).ok, false);
  changed(); assert.equal(entries.size, 1);
  const incompatible = { ...official, inject: undefined };
  entries.add(incompatible); changed();
  assert.equal(entries.size, 3);
  assert.match([...entries].find(item => item.priority < 0).registrant, /local-guard/);
  entries.delete(incompatible); entries.add(official); changed();
  const replacement = [...entries].find(item => item.priority === active.priority).inject();
  assert.equal((await actions.transcribe(request, signal)).ok, false);
  assert.equal(await replacement.transcribe(request, signal), voice);
  const [lateNotification] = listeners;
  unload(); lateNotification();
  assert.equal((await replacement.transcribe(request, signal)).ok, false);
  await assert.rejects(replacement.configure({ language: 'en' }));
  assert.equal(host.calls.length, 2);
  assert.equal(entries.size, 2); assert.ok(entries.has(official));
  assert.equal(listeners.size, 0);
});

// Exercise the installed Client factories only up to slot registration. No
// rendering, browser, microphone, network, profile or Settings service needed.
function loadClient(js) {
  let registration;
  const loader = { load(value) { registration = value; } };
  runInNewContext(js, { window: { __ModuleLoader__: loader }, AbortController, queueMicrotask }, { timeout: 1000 });
  return registration.factory(id => {
    if (id === '@deepseek-ai/dsh-client-store') return {
      createSnapshotStore(value) {
        return { getSnapshot: () => value, set(next) { value = next; } };
      },
    };
    return {};
  });
}

test('standalone bundle waits without claiming other controls, then releases all subscriptions', async () => {
  const compat = loadClient(await read('client.js'));
  const cleanup = [], subscriptions = new Set();
  let locale;
  compat.apply({
    effect(init) { cleanup.push(init()); },
    locale: { register(ns) { locale = ns; return () => { locale = undefined; }; }, bind: () => key => key },
    slots: {
      inject(_, init) { cleanup.push(init()); },
      entries: () => [{ module: 'another-implementation', locale: 'voice-input' }],
      subscribe(name) { subscriptions.add(name); return () => subscriptions.delete(name); },
      register: () => assert.fail('no official voice entry'),
    },
  });
  assert.equal(locale, 'local-voice-input-compat');
  assert.deepEqual([...subscriptions], [activity, 'plugins.bundle.config', 'plugins.bundle.activation']);
  for (const off of cleanup.reverse()) off();
  assert.equal(locale, undefined);
  assert.equal(subscriptions.size, 0);
});

test('the built client keeps the installed DSH recording factory and device actions on all three slots',
  { skip: !withDsh }, async t => {
    const require = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
    const vendor = loadClient(await readFile(require.resolve(`${officialPackage}/client`), 'utf8'));
    const compat = loadClient(await read('client.js'));
    const { SlotCore } = loadClient(await readFile(require.resolve('@deepseek-ai/dsh-client-ui-slots/client'), 'utf8'));
    const slots = new SlotCore();
    const surfaces = [activity, 'plugins.bundle.config', 'plugins.bundle.activation'];
    const removeRoot = slots.register({ name: 'root', children: {
      [activity]: { kind: 'single', scope: 'session' },
      'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
      'plugins.bundle.activation': { kind: 'keyed', scope: 'root' },
    } }, () => null);
    const noop = () => {};
    const context = module => ({
      remote: {
        $mount: () => noop,
        $stream: () => ({ async *[Symbol.asyncIterator]() {}, dispose: noop }),
      },
      inject(names, init) {
        // The shipped voice UI uses the new associate separator in 0.4.
        if (names.includes('remote:speech') || names.includes('remote.speech')) init(this);
        return { dispose: noop };
      },
      locale: { register: () => noop, bind: () => noop },
      effect(init) { t.after(init()); },
      slots: {
        inject(name, init) { assert.ok(slots.spec(name)); t.after(init()); },
        entries: name => slots.entries(name),
        subscribe: (name, fn) => slots.subscribe(name, fn),
        register: (options, component) => slots.register({ ...options, module }, component),
      },
    });
    t.after(await vendor.apply(context(officialPackage)));
    for (const name of surfaces) assert.equal(slots.entries(name).length, 1);
    compat.apply(context(JSON.parse(await read('package.json')).name));
    for (const name of surfaces) {
      const matches = slots.entries(name);
      assert.equal(matches.length, 3);
      const [active, guard, official] = matches;
      assert.equal(slots.entriesOfSlot(name)[0], active);
      assert.equal(active.options.key, official.options.key);
      assert.match(guard.registrant, /local-guard/);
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
      slots.reportEntryError(name, active, Error('render failure'), { abdicate: true });
      assert.equal(slots.entriesOfSlot(name)[0], guard);
    }
    removeRoot();
    for (const name of surfaces) assert.equal(slots.entries(name).length, 0);
  });

test('the installed DSH composer disables stock CPU and cloud, pinning both default and automatic routes', { skip: !withDsh }, async t => {
  const require = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
  const { composeEntries, loadOverlayPatches } = require('@deepseek-ai/dsh-app-boot');
  const { interpolate } = require('@deepseek-ai/cordis-plugin-loader');
  const base = require.resolve('@deepseek-ai/dsh-experimental-voice-input-bundle/cordis.patch.yml');
  const patch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url));
  const rows = composeEntries([loadOverlayPatches('dsh', base), loadOverlayPatches('dsh', patch)]);
  const row = id => rows.find(item => item.id === id);
  assert.equal(row('speech-to-text-deepseek').disabled, true);
  assert.equal(row('speech-to-text').config.defaultProvider, ACCEL_ID);
  assert.deepEqual(row('speech-to-text').config.autoOrder, [ACCEL_ID]);
  assert.ok(row('speech-to-text-sensevoice').config.dataRoot);
  // Our override is unconditional even if the upstream bundle uses a platform check.
  const disabled = row('speech-to-text-sensevoice').disabled ?? false;
  const disabledOn = (platform, arch) => interpolate({ process: { platform, arch } }, disabled);
  for (const platform of ['linux', 'win32', 'darwin', 'android']) {
    for (const arch of ['arm64', 'x64']) assert.equal(disabledOn(platform, arch), true);
  }

  // Exercise the shipped resolver with a local test double; never start a model or a network adapter.
  const { Context } = require('@deepseek-ai/cordis');
  const root = new Context();
  t.after(() => root.fiber.dispose());
  for (const defaultProvider of [ACCEL_ID, 'auto']) {
    const fiber = await (root.use ?? root.plugin).call(root, require(row('speech-to-text').name).default, { ...row('speech-to-text').config, defaultProvider });
    const service = root.speechToText;
    const input = { audio: new Uint8Array() };
    assert.throws(() => service.resolve(input));
    const unregister = service.register({ info: catalog.providers[0], transcribe: async () => voice.value });
    const pinned = service.resolve(input);
    assert.equal(pinned.provider.info.id, request.providerId);
    assert.throws(() => service.resolve({ ...input, providerId: 'sensevoice-local' }));
    assert.throws(() => service.resolve({ ...input, providerId: 'deepseek-asr' }));
    assert.equal(await service.transcribe(pinned, new AbortController().signal), voice.value);
    await unregister();
    await assert.rejects(service.transcribe(pinned, new AbortController().signal));
    assert.throws(() => service.resolve(input));
    await fiber.dispose();
  }
});

test('ship matching translations, only the official recorder, and no bridge, picker or overlay', async () => {
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(manifest.engines?.dsh, undefined);
  assert.equal(manifest.peerDependencies, undefined);
  // The UI row cannot register a second GPU provider even when both bundles load.
  apply(new Proxy({}, { get: () => assert.fail('the UI bridge must not use host services') }));
  const patch = await read('cordis.patch.yml');
  assert.ok(patch.includes(`defaultProvider: ${ACCEL_ID}\n    autoOrder: [${ACCEL_ID}]`));
  assert.match(patch, /- id: speech-to-text-sensevoice\s+name: '@deepseek-ai\/dsh-experimental-speech-to-text-sensevoice'\s+disabled: true/);
  assert.match(patch, /- id: speech-to-text-deepseek\s+name: '@deepseek-ai\/dsh-speech-to-text-deepseek'\s+disabled: true/);
  const en = JSON.parse(await read('locale/en.json')), zh = JSON.parse(await read('locale/zh.json'));
  assert.deepEqual(Object.keys(en.ui).sort(), Object.keys(zh.ui).sort());
  assert.match(zh.ui.missing, /安装并启用「本地语音识别/);
  assert.match(en.ui.missing, /install and enable Local speech recognition/);
  assert.doesNotMatch(zh.ui.notReady + en.ui.notReady, /安装|install/i);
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
