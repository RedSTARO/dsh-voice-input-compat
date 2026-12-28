import { readFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { authorized } from './authorization.js';
import { ACCEL_ID, ACCEL_NAME } from './flow.js';
import { startWorker } from './recognizer.js';

const languages = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'];
const unavailable = () => new Error('Local SenseVoice GPU unavailable');

async function availableMemory() {
  // Older Node releases report MemFree, excluding reclaimable Linux cache.
  const info = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const kb = info.match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1];
  return kb ? Number(kb) * 1024 : freemem();
}

// Same canonical PCM16 mono 16 kHz format as the DSH speech Remote. Also
// enforce it for direct Host calls: do not send malformed audio to a worker.
function duration(audio) {
  if (!(audio instanceof Uint8Array) || audio.byteLength < 46 || audio.byteLength > 4 * 1024 * 1024
    || audio.byteLength % 2) throw unavailable();
  const wav = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8
    || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000
    || wav.readUInt32LE(28) !== 32000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16
    || wav.toString('latin1', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44) throw unavailable();
  return (wav.length - 44) / 32000;
}

// Only the Vulkan worker can transcribe. No access to another recognizer or
// to the speech registry, regardless of duration, failure or available memory.
export function localRecognizer(home, digest, memory = availableMemory) {
  const lifetime = new AbortController();
  const queue = [];
  let running, worker, idle;

  async function stop() {
    clearTimeout(idle);
    const previous = worker;
    if (previous) {
      await previous.stop();
      if (worker === previous) worker = undefined;
    }
  }

  async function recognize({ input, signal, audioSeconds }) {
    const { language, audio } = input;
    if (worker?.stopped) await stop();
    signal.throwIfAborted();
    clearTimeout(idle);
    const started = performance.now();
    try {
      const available = await memory();
      if (!Number.isFinite(available) || available < (worker ? 512 : 1024) * 1024 * 1024) throw unavailable();
      const options = await authorized(home, digest, settings => {
        if (signal.aborted) return;
        worker ??= startWorker(settings);
        return settings;
      });
      signal.throwIfAborted();
      if (!options) throw unavailable();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]);
      const text = await worker.transcribe({ language, audio }, deadline);
      deadline.throwIfAborted();
      idle = setTimeout(stop, options.idleMs);
      idle.unref();
      // An empty transcript is surfaced by the official recorder as no speech.
      return { text, audioSeconds, inferenceSeconds: (performance.now() - started) / 1000 };
    } catch {
      await stop();
      signal.throwIfAborted();
      throw unavailable();
    }
  }

  function pump() {
    if (running || !queue.length || lifetime.signal.aborted) return;
    const next = queue.shift();
    next.signal.removeEventListener('abort', next.cancel);
    running = recognize(next).then(next.resolve, next.reject).finally(() => {
      running = undefined;
      pump();
    });
  }
  return {
    provider: {
      info: { id: ACCEL_ID, name: ACCEL_NAME, location: 'host-local', languages },
      async transcribe(input, caller) {
        const signal = AbortSignal.any([caller, lifetime.signal]);
        signal.throwIfAborted();
        if (queue.length >= 3 || !languages.includes(input?.language)) throw unavailable();
        const audioSeconds = duration(input.audio);
        return new Promise((resolve, reject) => {
          const job = { input, signal, audioSeconds, resolve, reject, cancel() {
            const i = queue.indexOf(job);
            if (i !== -1) queue.splice(i, 1);
            reject(unavailable());
          } };
          signal.addEventListener('abort', job.cancel, { once: true });
          queue.push(job);
          pump();
        });
      },
    },
    async dispose() {
      lifetime.abort();
      await running;
      await stop();
    },
  };
}
