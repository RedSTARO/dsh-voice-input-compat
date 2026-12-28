import { spawn } from 'node:child_process';

const MAX_REPLY = 128 * 1024;
const failure = () => new Error('Local SenseVoice accelerator unavailable');

// Single-flight JSONL. Neither recording nor transcript goes in argv, a file,
// collected subprocess output or a log. Separate process group includes sg.
export function startWorker({ home, directory, fd }) {
  const child = spawn('/proc/self/fd/3', [], {
    cwd: directory, detached: true, stdio: ['pipe', 'pipe', 'ignore', fd],
    env: { HOME: home, LANG: 'C.UTF-8', PATH: '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
  });
  let pending, stopping = false, killTimer;
  const done = new Promise(resolve => child.once('close', () => {
    clearTimeout(killTimer);
    stopping = true;
    pending?.finish();
    resolve();
  }));
  function kill(signal) {
    // The group can still own the pipe after a launcher exits.
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); } catch {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    }
  }
  function stop() {
    if (!stopping) {
      stopping = true;
      pending?.finish();
      child.stdin.destroy();
      kill('SIGTERM');
      killTimer = setTimeout(() => {
        kill('SIGKILL');
        child.stdout.destroy();
      }, 500);
      killTimer.unref();
    }
    return done;
  }
  child.on('error', stop);
  child.on('exit', stop);
  child.stdin.on('error', stop);
  child.stdout.on('error', stop);
  child.stdout.on('end', stop);
  child.stdout.on('data', chunk => {
    if (!pending || stopping || pending.bytes + chunk.length > MAX_REPLY) { stop(); return; }
    pending.chunks.push(chunk);
    pending.bytes += chunk.length;
    const end = chunk.indexOf(10);
    if (end < 0) return;
    if (end === chunk.length - 1) {
      try {
        const line = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pending.chunks));
        const reply = JSON.parse(line);
        if (reply?.backend === 'vulkan' && typeof reply.text === 'string' && Object.keys(reply).length === 2) {
          pending.finish(reply.text.trim());
          return;
        }
      } catch { /* Never forward JSON parse errors containing worker output. */ }
    }
    stop();
  });
  return {
    get stopped() { return stopping; }, stop,
    async transcribe({ audio, language }, signal) {
      signal.throwIfAborted();
      if (stopping || pending) throw failure();
      return new Promise((resolve, reject) => {
        pending = {
          bytes: 0, chunks: [],
          finish(text) {
            signal.removeEventListener('abort', stop);
            pending = undefined;
            if (text === undefined) reject(failure());
            else resolve(text);
          },
        };
        signal.addEventListener('abort', stop, { once: true });
        const bytes = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
        try { child.stdin.write(JSON.stringify({ audio: bytes.toString('base64'), language }) + '\n'); }
        catch { stop(); }
      });
    },
  };
}
