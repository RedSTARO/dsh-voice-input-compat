// Explicit, offline smoke test only. No profile modifications, microphone,
// asset downloads, saved requests, transcripts, or output from the engines.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import * as plugin from '../index.js';
import { authorized } from '../src/authorization.js';
import { ACCEL_ID, localVoiceActions, voicePreferences } from '../src/flow.js';

const median = times => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

async function main() {
  const home = homedir();
  const config = await authorized(home, null, ({ directory }) => ({ directory }));
  if (!config || !process.env.DSH_INSTALL_DIR) throw Error('Setup unavailable');
  const require = createRequire(`${process.env.DSH_INSTALL_DIR}/package.json`);
  const { Context } = require('@deepseek-ai/cordis');
  const Speech = require('@deepseek-ai/dsh-experimental-speech-to-text').default;
  const { validateWave } = require('@deepseek-ai/dsh-experimental-speech-to-text/wave');
  const { composeEntries, loadOverlayPatches } = require('@deepseek-ai/dsh-app-boot');
  const base = require.resolve('@deepseek-ai/dsh-experimental-voice-input-bundle/cordis.patch.yml');
  const patch = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url));
  const rows = composeEntries([loadOverlayPatches('dsh', base), loadOverlayPatches('dsh', patch)]);
  const row = id => rows.find(item => item.id === id);
  assert.equal(row('speech-to-text-sensevoice').disabled, true);
  assert.equal(row('speech-to-text-deepseek').disabled, true);
  assert.deepEqual(row('speech-to-text').config.autoOrder, [ACCEL_ID]);
  assert.equal(row('speech-to-text').config.defaultProvider, ACCEL_ID);
  const root = new Context();
  const caller = AbortSignal.timeout(120000);
  const samples = [];
  for (const language of ['zh', 'en']) {
    const audio = await readFile(join(config.directory, 'samples', `${language}.wav`));
    const seconds = validateWave(audio, 120);
    samples.push({ audio, language, seconds, sample: language });
  }
  if (process.argv.includes('--control')) {
    // The upstream control has a LIST chunk. Rebuild the canonical DSH
    // header in memory, preserving the original PCM including leading silence.
    const raw = await readFile(join(config.directory, 'samples', 'control.wav'));
    const offset = raw.indexOf('data', 36);
    if (offset < 36) throw Error('Invalid control');
    const audio = Buffer.concat([raw.subarray(0, 36), raw.subarray(offset, offset + 8 + raw.readUInt32LE(offset + 4))]);
    audio.writeUInt32LE(audio.length - 8, 4);
    const seconds = validateWave(audio, 120);
    samples.push({ audio, language: 'zh', seconds, sample: 'control' });
  }
  if (process.argv.includes('--long')) {
    // Exercise the old cutoff, a multi-chunk recording and the UI's full limit.
    const pcm = samples[0].audio.subarray(44);
    for (const seconds of [11, 30, 120]) {
      const audio = Buffer.alloc(44 + seconds * 32000);
      samples[0].audio.copy(audio, 0, 0, 44);
      for (let offset = 44; offset < audio.length; offset += pcm.length) pcm.copy(audio, offset);
      audio.writeUInt32LE(audio.length - 8, 4);
      audio.writeUInt32LE(audio.length - 44, 40);
      assert.equal(validateWave(audio, 120), seconds);
      samples.push({ audio, language: 'auto', seconds, sample: `long-${seconds}`, repeat: 1 });
    }
  }

  try {
    await root.plugin(Speech, row('speech-to-text').config);
    await root.plugin(plugin);
    const speech = root.speechToText;
    for await (const snapshot of speech.follow(AbortSignal.any([caller, AbortSignal.timeout(10000)]))) {
      if (snapshot.providers.some(p => p.id === ACCEL_ID)) break;
    }
    assert.deepEqual(speech.listProviders().map(p => p.id), [ACCEL_ID]);
    assert.equal(speech.resolve({ audio: samples[0].audio }).provider.info.id, ACCEL_ID);
    for (const providerId of ['sensevoice-local', 'deepseek-asr']) {
      assert.throws(() => speech.resolve({ providerId, audio: samples[0].audio }));
    }
    const actions = localVoiceActions({
      hooks: { speechReadiness: { getSnapshot: () => ({ connected: true, catalog: speech.snapshot() }) } },
      async transcribe({ providerId, audioBase64, language }, signal) {
        if (providerId !== ACCEL_ID) throw Error('No accelerator route');
        const spec = speech.resolve({ providerId, audio: Buffer.from(audioBase64, 'base64'), language });
        return { ok: true, value: await speech.transcribe(spec, signal) };
      },
    }, voicePreferences());
    await actions.configure({ providerId: 'auto' });
    const { providerId } = actions.hooks.speechReadiness.getSnapshot().catalog.selection;
    assert.equal(providerId, ACCEL_ID);
    for (const sample of samples) {
      const { audio, language, seconds } = sample;
      const timings = [];
      for (let i = 0; i < (sample.repeat ?? 4); i++) {
        const start = performance.now();
        const res = await actions.transcribe({ language, providerId, audioBase64: audio.toString('base64') }, caller);
        timings.push(Math.round(performance.now() - start));
        if (!res.ok || !res.value.text || res.value.audioSeconds !== seconds) throw Error('GPU unavailable');
        const normalized = normalize(res.value.text);
        if (sample.repeat && normalized.length < Math.floor(seconds / samples[0].seconds) * 6) throw Error('Truncated transcription');
        if (i && sample.reference !== normalized) throw Error('Unstable output');
        sample.reference = normalized;
      }
      console.log({ sample: sample.sample, seconds, route: 'vulkan', firstMs: timings[0],
        ...(timings.length > 1 ? { warmMedianMs: median(timings.slice(1)) } : {}) });
    }
  } finally { await root.fiber.dispose(); }
}

if (!process.env.NODE_TEST_CONTEXT) {
  main().catch(() => {
    console.error('SenseVoice GPU smoke failed: verify the local authorization, WAV samples, Vulkan support and provider configuration.');
    process.exitCode = 1;
  });
}
