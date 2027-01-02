import { localVoiceActions, voicePreferences } from './flow.js';

const NS = 'local-voice-input-compat';
const VENDOR = '@deepseek-ai/dsh-experimental-client-ui-voice-input';
const BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle';

// Follow only the official registration, even when Voice input is enabled later.
// Leave recording, microphone selection, draft edits and their lifetimes to DSH.
export function followVoice(slots, name, key, preferences, guard, wrap) {
  return slots.inject(name, () => {
    let source, remove, disposed = false;
    function sync() {
      if (disposed) return;
      const next = slots.entries(name).find(entry => entry.module === VENDOR && entry.locale === 'voice-input'
        && entry.options?.key === key);
      if (next === source) return;
      source = next;
      remove?.();
      remove = undefined;
      if (next) {
        // Single and keyed slots fall through on a render failure. Never fall
        // through to unfiltered speech actions, even with a stale Host catalog.
        const protect = slots.register({ name, key, priority: -74, locale: NS,
          registrant: `${NS}:local-guard` }, guard);
        // Slot notifications are microtask-batched. An old recording can finish
        // after the entry left but before sync() or React cleanup runs.
        let release, live = true;
        const isCurrent = () => live && slots.entries(name).includes(next);
        remove = () => {
          live = false;
          try { release?.(); } finally { protect(); }
        };
        if (typeof next.inject !== 'function' || typeof next.component !== 'function') return;
        release = slots.register({ name, key, priority: -75, locale: next.locale,
          inject: (...args) => localVoiceActions(next.inject(...args), preferences, isCurrent),
          registrant: `${NS}:sensevoice` }, wrap ? wrap(next.component) : next.component);
      }
    }
    sync();
    const unsubscribe = slots.subscribe(name, sync);
    return () => { disposed = true; unsubscribe(); remove?.(); };
  });
}

// Only adjust text in existing DSH controls. The origin never selects a recorder.
export function localVoiceText(t, tr, secure = globalThis.isSecureContext) {
  return (key, args) => {
    if (key === 'unavailable' && secure === false) return tr('https');
    if (key === 'start') return tr('startLocal');
    if (key === 'dictate') return tr('dictateLocal');
    if (key === 'failure.service-error') return tr('service');
    // DSH uses this key even when the first provider snapshot has not arrived.
    if (key === 'setupPrompt.unavailableBody' && secure !== false) return tr('notReady');
    if (key === 'local') return tr('localOnly');
    if (key === 'providerAuto') return tr('autoLocal');
    if (key === 'selection.autoHelp') return tr('autoHelp');
    return t(key, args);
  };
}

export function voicePlugin(React, dictionaries) {
  const { createElement: h } = React;
  // Only the two fallback messages are ours. Match the compact activity text
  // in the composer and the neutral FailureNotice in bundle details.
  const activity = {
    flex: '1 1 auto', minWidth: 0, fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere',
    color: 'var(--dsw-alias-label-secondary)',
  };
  const notice = {
    ...activity, flex: 'none', margin: '12px 0', padding: '10px 12px', borderRadius: 'var(--dsw-radius-md, 12px)',
    background: 'var(--dsw-alias-bg-module-platform)',
  };
  const failure = text => h('p', { role: 'alert', style: notice }, text);
  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries));
      const tr = ctx.locale.bind(NS);
      const preferences = voicePreferences();
      const guard = ({ t }) => failure(t('blocked'));
      const official = (Component, props) => h(Component, { ...props, t: localVoiceText(props.t, tr) });

      followVoice(ctx.slots, 'conversation.input.activity', undefined, preferences,
        ({ t }) => h('span', { role: 'alert', style: activity }, t('blocked')),
        VoiceInput => props => official(VoiceInput, props));
      followVoice(ctx.slots, 'plugins.bundle.config', BUNDLE, preferences, guard,
        VoicePreparation => function LocalSettings(props) {
          const missing = props.useSpeechReadiness(state => state.connected && !!state.catalog && !state.catalog.providers.length);
          if (missing) return failure(tr('missing'));
          return official(VoicePreparation, props);
        });
      followVoice(ctx.slots, 'plugins.bundle.activation', BUNDLE, preferences, guard);
    },
  };
}
