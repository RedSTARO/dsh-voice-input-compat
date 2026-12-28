import { homedir } from 'node:os';
import { authorized } from './src/authorization.js';
import { localRecognizer } from './src/provider.js';

// No microphone, new RPC, automatic download or edits to the DSH profile.
export function apply(ctx) {
  if (process.platform !== 'linux' || !process.getuid()) return;
  ctx.inject(['speechToText'], async host => {
    const home = homedir();
    const digest = await authorized(home, null, options => options.sha256);
    if (!digest) return;
    host.effect(() => {
      const engine = localRecognizer(home, digest);
      const unregister = host.speechToText.register(engine.provider);
      return async () => {
        const removing = unregister();
        await engine.dispose();
        await removing;
      };
    });
  });
}
