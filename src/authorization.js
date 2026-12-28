import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';

// Local administrator opt-in, never a Client option, remote path or shell command.
async function privateFile(path, limit, executable) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await fd.stat();
    if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 0o7077) || s.nlink !== 1
      || s.size < 1 || s.size > limit || (executable && !(s.mode & 0o100))) throw new Error('Invalid local file');
    return fd;
  } catch (error) {
    await fd.close();
    throw error;
  }
}

// Validate again before every request, even when reusing a warm worker. Hand
// spawn the verified descriptor rather than reopening a possibly replaced path.
export async function authorized(home, expectedDigest, use) {
  const directory = join(home, '.local', 'share', 'dsh-local-ai', 'voice');
  try {
    if (await realpath(directory) !== directory) return;
    let dir = home;
    for (const part of ['', '.local', 'share', 'dsh-local-ai', 'voice']) {
      dir = join(dir, part);
      const s = await lstat(dir);
      if (!s.isDirectory() || s.uid !== process.getuid() || (s.mode & (part === 'voice' ? 0o077 : 0o022))) return;
    }
    const config = await privateFile(join(directory, 'acceleration.json'), 4096, false);
    let settings;
    try { settings = JSON.parse(await config.readFile('utf8')); } finally { await config.close(); }
    const { enabled, sha256, timeoutMs = 45000, idleMs = 30000 } = settings;
    if (enabled !== true || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)
        || (expectedDigest && sha256 !== expectedDigest)
        || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000
        || !Number.isInteger(idleMs) || idleMs < 1000 || idleMs > 300000) return;
    const launcher = await privateFile(join(directory, 'recognize'), 1024 * 1024, true);
    try {
      if (createHash('sha256').update(await launcher.readFile()).digest('hex') !== sha256) return;
      return use({ directory, home, fd: launcher.fd, sha256, timeoutMs, idleMs });
    } finally { await launcher.close(); }
  } catch {
    // Missing, disabled or unreadable installations refuse transcription.
    // Do not expose config contents, diagnostics or the host's private paths.
    return undefined;
  }
}
