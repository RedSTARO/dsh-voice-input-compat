import { localVoiceActions, voicePreferences } from './flow.js';

const NS = 'local-voice-input-compat';
const VENDOR = '@deepseek-ai/dsh-experimental-client-ui-voice-input';
const BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle';

// Follow only the official registration, even when Voice input is enabled later.
// Leave recording, microphone selection, draft edits and their lifetimes to DSH.
export function followVoice(slots, name, key, preferences, guard, wrap) {
  return slots.inject(name, () => {
    let source, remove;
    function sync() {
      const next = slots.entries(name).find(entry => entry.module === VENDOR && entry.locale === 'voice-input'
        && entry.options.key === key && typeof entry.inject === 'function' && typeof entry.component === 'function');
      if (next === source) return;
      remove?.();
      source = next;
      remove = undefined;
      if (next) {
        // Single and keyed slots fall through on a render failure. Never fall
        // through to unfiltered speech actions, even with a stale Host catalog.
        const protect = slots.register({ name, key, priority: -74, locale: NS,
          registrant: `${NS}:local-guard` }, guard);
        const release = slots.register({ name, key, priority: -75, locale: next.locale,
          inject: (...args) => localVoiceActions(next.inject(...args), preferences),
          registrant: `${NS}:sensevoice` }, wrap ? wrap(next.component) : next.component);
        remove = () => { release(); protect(); };
      }
    }
    sync();
    const unsubscribe = slots.subscribe(name, sync);
    return () => { unsubscribe(); remove?.(); };
  });
}

// Only adjust text in existing DSH controls. The origin never selects a recorder.
export function localVoiceText(t, tr, secure = globalThis.isSecureContext) {
  return (key, args) => {
    if (key === 'unavailable' && secure === false) return tr('https');
    if (key === 'dictate') return tr('dictateLocal');
    if (key === 'failure.service-error') return tr('service');
    if (key === 'providerAuto') return tr('autoLocal');
    if (key === 'selection.autoHelp') return tr('autoHelp');
    return t(key, args);
  };
}

export function voicePlugin(React, dictionaries) {
  const { createElement: h } = React;
  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries));
      const tr = ctx.locale.bind(NS);
      const preferences = voicePreferences();
      const guard = ({ t }) => h('span', { role: 'alert' }, t('blocked'));
      const official = (Component, props) => h(Component, { ...props, t: localVoiceText(props.t, tr) });

      followVoice(ctx.slots, 'conversation.input.activity', undefined, preferences, guard,
        VoiceInput => props => official(VoiceInput, props));
      followVoice(ctx.slots, 'plugins.bundle.config', BUNDLE, preferences, guard,
        VoicePreparation => function LocalSettings(props) {
          const missing = props.useSpeechReadiness(state => state.connected && !!state.catalog && !state.catalog.providers.length);
          if (missing) return h('p', { role: 'alert' }, tr('missing'));
          return h(React.Fragment, null, h('p', { role: 'status' }, tr('localOnly')), official(VoicePreparation, props));
        });
      followVoice(ctx.slots, 'plugins.bundle.activation', BUNDLE, preferences, guard);
    },
  };
}
