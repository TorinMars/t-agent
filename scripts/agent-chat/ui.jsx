// The chat view of one conversation. assistant-ui supplies the thread (message list, scroll-to-bottom, part rendering); the access
// level, permission / question cards and the composer are ours because they talk to this server's API (see store.js).
import React, { useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useAuiState, useExternalStoreRuntime,
} from '@assistant-ui/react';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/common';
import { toMessages } from './convert.mjs';
import { useSharedDraft } from '../h5-shell/shared-draft.mjs';
import { approvalKey, badgeText, isWaiting, takesFocus, typesText, waitingCount } from './approval-keys.mjs';
import ReactMarkdown from 'react-markdown';
import { callBrief, questionAnswers, capitalize, diffLines, groupLabel, isSubAgentCall, limitBars, limitText, modelName, subAgents, tokens, viewItems, visibleLimits } from './format.mjs';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_FILE_CHARS = 200 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const ACCEPT = `${IMAGE_TYPES.join(',')},text/*,.md,.json,.js,.ts,.py,.log,.csv,.yml,.yaml,.sh`;

const t = text => (typeof I18n !== 'undefined' ? I18n.t(text) : text);
const coarse = () => { try { return window.matchMedia('(pointer: coarse)').matches; } catch { return false; } };
// True for a key press that belongs to an IME composition. WebKit ends the composition before the Enter that picks a candidate,
// so isComposing is already false there; keyCode 229 still marks the press.
const imeKey = event => !!(event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229);
const mac = () => /Mac|iPhone|iPad/.test(navigator.platform || '');

const Icon = ({ d, fill }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const ICONS = {
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4v6M9 14v6', shield: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z', list: 'M5 6h14M5 12h14M5 18h9', lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z', bolt: 'M13 2L5 14h6l-1 8 8-12h-6z', model: 'M8 8h8v8H8zM4 4h16v16H4zM9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3',
  copy: 'M9 9h11v11H9zM5 15V5h10', fork: 'M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 1 3 3v6M6 3v18M18 21v0', chat: 'M4 5h16v11H9l-5 4V5zM12 8v5M9.5 10.5h5', check: 'M5 12l5 5 9-10', plus: 'M12 5v14M5 12h14', chevron: 'M6 9l6 6 6-6', up: 'M12 19V5M5 12l7-7 7 7', stop: 'M6 6h12v12H6z', down: 'M12 5v14M5 12l7 7 7-7',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3', close: 'M6 6l12 12M18 6L6 18', edit: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4', expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7', collapse: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7', enter: 'M20 5v7a3 3 0 0 1-3 3H5m0 0l4-4m-4 4l4 4',
};


// ── Message parts ──
function Code({ className, children }) {
  const source = String(children ?? '');
  const language = /language-(\S+)/.exec(className || '')?.[1];
  const html = useMemo(() => {
    try { return language && hljs.getLanguage(language) ? hljs.highlight(source.replace(/\n$/, ''), { language, ignoreIllegals: true }).value : null; }
    catch { return null; }
  }, [source, language]);
  if (!className) return <code>{children}</code>; // inline code
  // hljs escapes the source, so its output is safe to insert.
  return html === null ? <code className={className}>{children}</code> : <code className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
const Link = ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
const MARKDOWN = { code: Code, a: Link };

function AgentText() {
  return <div className="ac-item ac-text"><MarkdownTextPrimitive remarkPlugins={[remarkGfm]} components={MARKDOWN} /></div>;
}

function UserText({ text }) {
  return <div className="ac-bubble">{text}</div>;
}

function Thinking({ text }) {
  return (
    <details className="ac-item ac-thinking">
      <summary>{t('Thinking')}</summary>
      <div className="ac-thinking-body">{text}</div>
    </details>
  );
}

const prettyInput = input => {
  if (!input || typeof input !== 'object') return String(input || '');
  if (typeof input.command === 'string' && Object.keys(input).length <= 2) return input.command;
  try { return JSON.stringify(input, null, 2); } catch { return ''; }
};

// The changes of an edit, for review: removed lines, added lines and the lines around them.
function DiffView({ lines }) {
  return (
    <pre className="ac-diff" translate="no">
      {lines.map((line, index) => (
        <span key={index} className={`ac-diff-line ${line.type}`}>{line.type === 'file' || line.type === 'hunk' ? line.text : `${line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}${line.text}` || ' '}</span>
      ))}
    </pre>
  );
}

// The state of one step: a ring that turns while it runs, a check when it is done, a cross when it failed.
function StepIcon({ status }) {
  return (
    <svg className={`ac-step-icon ${status}`} viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <circle cx="10" cy="10" r="8" fill="none" strokeWidth="1.6" />
      {status === 'done' ? <path d="M6.2 10.4l2.5 2.5 5-5.3" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /> : null}
      {status === 'error' ? <path d="M7 7l6 6M13 7l-6 6" fill="none" strokeWidth="1.7" strokeLinecap="round" /> : null}
    </svg>
  );
}

// One call of a group: its state and what it is about; opening it shows what was sent and what came back.
const SubAgentContext = React.createContext(null);

function ToolStep({ call }) {
  const sub = React.useContext(SubAgentContext);
  const changes = diffLines(call.args);
  const input = changes ? '' : prettyInput(call.args);
  return (
    <details className={`ac-item ac-tool ${call.status}`}>
      <summary>
        <StepIcon status={call.status} />
        <span className="ac-tool-name">{call.name}</span>
        <span className="ac-tool-brief">{callBrief(call.args)}</span>
      </summary>
      {changes ? <DiffView lines={changes} /> : null}
      {input ? <pre className="ac-tool-input">{input}</pre> : null}
      {call.output ? <pre className="ac-tool-output">{String(call.output)}</pre> : null}
      {sub && isSubAgentCall(call.name) && sub.known.has(call.id) ? <button type="button" className="ac-subagent-view" onClick={() => sub.open(call.id)}>{t('View sub-agent')}</button> : null}
    </details>
  );
}

// A question the agent asked, with what the person answered (or that it was skipped / is still waiting).
function AskCard({ data }) {
  const { call } = data;
  const answers = questionAnswers(call.output);
  const waiting = call.status === 'running';
  return (
    <section className={`ac-item ac-asked ${call.status}`} aria-label={t('Question')}>
      {call.args.questions.map((entry, index) => {
        const question = String((entry && entry.question) || '');
        const answer = answers.get(question);
        return (
          <div className="ac-asked-q" key={index}>
            <div className="ac-asked-text" translate="no">
              {entry && entry.header ? <span className="ac-question-chip">{String(entry.header)}</span> : null}
              <span>{question}</span>
            </div>
            <div className="ac-asked-answer" translate="no">{answer || <em>{t(waiting ? 'Waiting for your answer' : 'No answer')}</em>}</div>
          </div>
        );
      })}
    </section>
  );
}

// The tool calls of a turn as one folded line ("Ran 2 commands"); opened, a card with a row per call.
function ToolGroup({ data }) {
  const label = groupLabel(data.calls);
  const what = t(label.text);
  return (
    <details className={`ac-item ac-toolgroup${label.running ? ' running' : ''}${label.failed ? ' failed' : ''}`}>
      <summary>
        {label.running ? <StepIcon status="running" /> : null}
        <span translate="no">{what}</span>
        {label.failed ? <span className="ac-failed" translate="no">{`· ${t(`${label.failed} failed`)}`}</span> : null}
      </summary>
      <div className="ac-steps">{data.calls.map(call => <ToolStep key={call.id} call={call} />)}</div>
    </details>
  );
}

function Notice({ data }) {
  const style = data.kind === 'error' ? 'ac-error' : (data.level === 'warn' ? 'ac-warn' : 'ac-notice');
  return <div className={`ac-item ${style}`}><span>{data.text}</span></div>;
}

function Attachments({ data }) {
  return <div className="ac-chips">{data.map((name, index) => <span className="ac-chip" key={index}>{name}</span>)}</div>;
}

// "Initialized session": what the agent started with, folded away until asked for.
function Init({ data }) {
  return (
    <details className="ac-item ac-init">
      <summary>{t(data.text)}</summary>
      <dl className="ac-init-body">
        {data.details.map(([label, value]) => (
          <React.Fragment key={label}><dt>{t(label)}</dt><dd translate="no">{value}</dd></React.Fragment>
        ))}
      </dl>
    </details>
  );
}

const AGENT_PARTS = { Text: AgentText, Reasoning: Thinking, data: { by_name: { notice: Notice, init: Init, tools: ToolGroup, ask: AskCard } } };
const USER_PARTS = { Text: UserText, data: { by_name: { attachments: Attachments } } };

// The line under a message: when it was sent, copy, start a chat from here (fork) and start a new chat. Its data comes from `toMessages` (by message id),
// the actions from the Chat through this context.
const FooterContext = React.createContext(null);

function clock(at) {
  if (!at) return '';
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'numeric', day: 'numeric' })} ${time}`;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back to the old way below */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.cssText = 'position:fixed;opacity:0';
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

function MessageFooter({ id, user }) {
  const context = React.useContext(FooterContext);
  const [copied, setCopied] = useState(false);
  const footer = context && context.footers.get(id);
  if (!footer || (!user && context.running && context.lastId === id)) return null; // the agent's message is still being written
  const copy = async () => {
    if (await copyText(footer.text)) { setCopied(true); setTimeout(() => setCopied(false), 1500); } else context.notify(t('Could not copy'));
  };
  const forkLabel = user ? t('Start a chat from before this message') : t('Start a chat from here');
  return (
    <div className="ac-msg-foot">
      {footer.at ? <time className="ac-msg-time" dateTime={new Date(footer.at).toISOString()}>{clock(footer.at)}</time> : null}
      {footer.text ? <button type="button" className="ac-msg-btn" aria-label={t('Copy')} title={t('Copy')} onClick={copy}><Icon d={copied ? ICONS.check : ICONS.copy} /></button> : null}
      {context.canFork ? <button type="button" className="ac-msg-btn" aria-label={forkLabel} title={forkLabel} disabled={context.running} onClick={() => context.fork(footer.itemId)}><Icon d={ICONS.fork} /></button> : null}
      <button type="button" className="ac-msg-btn" aria-label={t('New chat')} title={t('New chat')} onClick={() => context.newChat()}><Icon d={ICONS.chat} /></button>
    </div>
  );
}

const messageId = () => useAuiState(state => state.message.id);
const AssistantMessage = () => { const id = messageId(); return <MessagePrimitive.Root className="ac-assistant"><MessagePrimitive.Parts components={AGENT_PARTS} /><MessageFooter id={id} /></MessagePrimitive.Root>; };
const UserMessage = () => { const id = messageId(); return <MessagePrimitive.Root className="ac-item ac-user"><MessagePrimitive.Parts components={USER_PARTS} /><MessageFooter id={id} user /></MessagePrimitive.Root>; };
const MESSAGES = { UserMessage, AssistantMessage };

// ── Permission, question and plan cards ──
// One question of the agent: a list of options to pick (one, or several when `multiSelect`), and always another answer of one's own.
// `value` is what will be sent: a string, or a list of strings when several can be picked.
function Question({ question, value, onChange }) {
  const options = question.options && question.options.length ? question.options : null;
  const multi = Boolean(question.multiSelect);
  const picked = multi ? value : [value];
  const labels = options ? options.map(option => option.label) : [];
  const [writing, setWriting] = useState(false);
  const [other, setOther] = useState('');
  const send = (nextPicked, nextOther, nextWriting) => {
    const extra = nextWriting && nextOther.trim() ? [nextOther.trim()] : [];
    onChange(multi ? [...nextPicked, ...extra] : (extra[0] || nextPicked[0] || ''));
  };
  const toggle = label => {
    const keep = picked.filter(entry => labels.includes(entry));
    const next = multi ? (keep.includes(label) ? keep.filter(entry => entry !== label) : [...keep, label]) : [label];
    if (!multi) setWriting(false);
    send(next, other, multi ? writing : false);
  };
  if (!options) {
    return (
      <label className="ac-question">
        <span className="ac-question-text">{question.question || question.header}</span>
        <input className="ac-question-input" translate="no" type={question.isSecret ? 'password' : 'text'} value={value || ''} onChange={event => onChange(event.target.value)} />
      </label>
    );
  }
  return (
    <fieldset className="ac-question">
      <legend className="ac-question-text">
        {question.header ? <span className="ac-question-chip" translate="no">{question.header}</span> : null}
        <span translate="no">{question.question}</span>
      </legend>
      {multi ? <span className="ac-question-hint">{t('Select all that apply')}</span> : null}
      <div className="ac-options" role={multi ? 'group' : 'radiogroup'}>
        {options.map(option => {
          const on = picked.includes(option.label) && !(writing && !multi);
          return (
            <label className={`ac-option${on ? ' on' : ''}`} key={option.label}>
              <input type={multi ? 'checkbox' : 'radio'} name={`q-${question.id}`} checked={on} onChange={() => toggle(option.label)} />
              <span className="ac-option-body" translate="no">
                <span className="ac-option-label">{option.label}</span>
                {option.description ? <span className="ac-option-desc">{option.description}</span> : null}
                {option.preview ? <pre className="ac-option-preview">{option.preview}</pre> : null}
              </span>
            </label>
          );
        })}
        {question.isOther !== false ? (
          <label className={`ac-option${writing ? ' on' : ''}`}>
            <input type={multi ? 'checkbox' : 'radio'} name={`q-${question.id}`} checked={writing} onChange={() => {
              const next = !writing;
              setWriting(next);
              send(multi ? picked.filter(entry => labels.includes(entry)) : [], other, next);
            }} />
            <span className="ac-option-body">
              <span className="ac-option-label">{t('Other…')}</span>
              {writing ? <input className="ac-question-input" translate="no" autoFocus placeholder={t('Your answer')} value={other} onChange={event => {
                setOther(event.target.value);
                send(multi ? picked.filter(entry => labels.includes(entry)) : [], event.target.value, true);
              }} /> : null}
            </span>
          </label>
        ) : null}
      </div>
    </fieldset>
  );
}

// A question counts as answered when something is picked or written.
const answered = (question, value) => (question.multiSelect ? Array.isArray(value) && value.length > 0 : typeof value === 'string' && value.trim() !== '');

// The plan the agent proposes, as formatted text, for the person to approve or to send back with comments.
function PlanReview({ request, reply, busy, agent }) {
  const [feedback, setFeedback] = useState('');
  return (
    <>
      <div className="ac-plan ac-text"><ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN}>{request.plan || t('The agent did not include the plan text.')}</ReactMarkdown></div>
      <textarea className="ac-question-input ac-plan-feedback" rows={2} translate="no" placeholder={t(`Tell ${agent.label} what to change (optional)`)} value={feedback} onChange={event => setFeedback(event.target.value)} />
      <div className="ac-request-actions">
        <button type="button" className="ac-allow" disabled={busy} onClick={() => reply({ allow: true })}>{t('Approve plan')}</button>
        <button type="button" className="ac-deny" disabled={busy} onClick={() => reply({ allow: false, message: feedback.trim() || undefined })}>{t('Keep planning')}</button>
      </div>
    </>
  );
}

function Request({ request, store, agent, composer }) {
  const questions = request.kind === 'question' && request.questions && request.questions.length ? request.questions : null;
  const [answers, setAnswers] = useState(() => Object.fromEntries((questions || []).map(question => [question.id, question.multiSelect ? [] : ''])));
  const [busy, setBusy] = useState(false);
  const reply = async body => {
    setBusy(true);
    const done = await store.answer(request.id, body);
    if (!done) setBusy(false); // answered requests disappear through permission_done
  };
  const changes = !questions && request.kind !== 'plan' ? diffLines(request.input) : null;
  const ready = questions ? questions.every(question => answered(question, answers[question.id])) : true;
  // An approval (not a question or a plan) takes the keys: it gets the focus when it appears (see takesFocus), Enter allows and Escape denies while the card
  // itself has the focus. The reason field under Deny is part of the card but has its own Enter (deny with the reason) and Escape (clear it first).
  const approval = !questions && request.kind !== 'plan';
  const card = useRef(null);
  const [reason, setReason] = useState('');
  const field = useRef(null);
  const reasons = approval && Boolean(agent.denyReason); // an agent whose denial cannot carry a reason has no field
  useEffect(() => {
    const node = card.current;
    if (!approval || !node) return;
    const box = composer && composer();
    if (takesFocus({ composerText: box ? box.text : '', active: document.activeElement, composer: box && box.node })) node.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = event => {
    if (!approval || busy) return;
    const onField = event.target === field.current;
    if (!onField && event.target !== card.current) return; // a button has its own Enter; nothing else is ours
    if (!onField && typesText(event)) { const box = composer && composer(); if (box) box.node.focus(); return; } // the character goes into the composer
    const action = approvalKey({ key: event.key, onField, reason, composing: imeKey(event), modified: event.ctrlKey || event.metaKey || event.altKey || event.shiftKey });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation();
    if (action === 'allow') void reply({ allow: true });
    else if (action === 'deny') void reply({ allow: false, message: reason.trim() || undefined });
    else if (action === 'clear') setReason('');
    else if (action === 'leave' && card.current) card.current.focus();
  };
  return (
    <div className={`ac-request ${request.kind || 'approval'}`} data-id={request.id} ref={card} tabIndex={approval ? -1 : undefined} onKeyDown={approval ? onKeyDown : undefined}>
      <div className="ac-request-title">{t(request.title) || `${t('Allow')} ${request.tool}?`}</div>
      {request.kind === 'plan' ? <PlanReview request={request} reply={reply} busy={busy} agent={agent} /> : (
        <>
          {questions ? questions.map(question => (
            <Question key={question.id} question={question} value={answers[question.id]} onChange={value => setAnswers(current => ({ ...current, [question.id]: value }))} />
          )) : changes ? <DiffView lines={changes} /> : <pre className="ac-request-detail" translate="no">{request.description || prettyInput(request.input)}</pre>}
          <div className="ac-request-actions">
            {questions ? (
              <>
                <button type="button" className="ac-allow" disabled={busy || !ready} onClick={() => reply({ allow: true, answers })}>{t('Submit')}</button>
                <button type="button" className="ac-deny" disabled={busy} onClick={() => reply({ allow: false })}>{t('Skip')}</button>
              </>
            ) : (
              <>
                <button type="button" className="ac-deny" disabled={busy} onClick={() => reply({ allow: false, message: reason.trim() || undefined })}>{t('Deny')}<kbd className="ac-keycap" aria-hidden="true">Esc</kbd></button>
                {request.canRemember ? <button type="button" className="ac-allow ac-remember" disabled={busy} onClick={() => reply({ allow: true, remember: true })}>{t('Allow for this session')}</button> : null}
                <button type="button" className="ac-allow" disabled={busy} onClick={() => reply({ allow: true })}>{t('Allow')}<kbd className="ac-keycap" aria-hidden="true">Enter</kbd></button>
              </>
            )}
          </div>
          {reasons ? <input ref={field} className="ac-question-input ac-deny-reason" type="text" translate="no" aria-label={t('Tell the agent why (optional)')} placeholder={t('Tell the agent why (optional)')} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /> : null}
        </>
      )}
    </div>
  );
}

// ── Composer ──
const readAs = (file, how) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader[how](file);
});

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

// The run state as one button in the footer. Running: the Stop button, with the time the turn has run inside it and a marquee over it. Idle: "Ready".
// A turn that has finished (and was not stopped by the person) breathes green until the person touches the page, so a finished turn is not missed.
function RunButton({ state, store }) {
  const running = state.status === 'running';
  const [now, setNow] = useState(() => Date.now());
  const [done, setDone] = useState(false);
  const seen = useRef(state.lastTurn ? state.lastTurn.n : 0);
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    const turn = state.lastTurn;
    if (running) { setDone(false); return; }
    if (turn && turn.n !== seen.current) { seen.current = turn.n; setDone(!turn.stopped); }
  }, [state.lastTurn, running]);
  useEffect(() => {
    if (!done) return undefined;
    const clear = () => setDone(false);
    document.addEventListener('pointerdown', clear);
    document.addEventListener('keydown', clear);
    return () => { document.removeEventListener('pointerdown', clear); document.removeEventListener('keydown', clear); };
  }, [done]);
  if (isWaiting(state)) {
    // A request waits for the person: the pill says so in the timer's place, and Stop stays one tap away beside it.
    return (
      <>
        <span className="ac-run ac-waiting" role="status"><span className="ac-run-light" aria-hidden="true" />{t('Waiting for you')}</span>
        <button type="button" className="ac-stop ac-stop-beside" aria-label={t('Stop')} title={t('Stop')} onClick={() => void store.stop()}><Icon d={ICONS.stop} fill /></button>
      </>
    );
  }
  if (running) {
    const label = formatElapsed(state.runningSince ? now - state.runningSince : 0);
    return (
      <button type="button" className="ac-run ac-stop running" role="status" aria-label={`${t('Stop')} · ${label}`} title={t('Stop')} onClick={() => void store.stop()}>
        <Icon d={ICONS.stop} fill />
        <span className="ac-elapsed">{label}</span>
      </button>
    );
  }
  return <span className={`ac-run${done ? ' done' : ''}`} role="status"><span className="ac-run-light" aria-hidden="true" />{t(done ? 'Done' : 'Ready')}</span>;
}

// Speech to text with the speech model of the page (VoiceInput in voice-input.js: Fun-ASR, the same as the Chinese input box), not the browser's own
// recognizer. A tap starts recording, the next tap stops it. VoiceInput writes into a textarea, but React owns the real one (a value set from outside
// does not reach its state), so VoiceInput gets a detached textarea and every change of that one is copied into the chat text after what was typed
// before the recording. The button only exists where the page loaded voice-input.js.
function Mic({ text, setText, notify, voiceRef }) {
  const button = useRef(null);
  const latest = useRef(text);
  latest.current = text;
  const Voice = typeof window !== 'undefined' ? window.VoiceInput : undefined;
  useEffect(() => {
    const node = button.current;
    if (!node || !Voice || !Voice.attach) return undefined;
    const proxy = document.createElement('textarea');
    let typed = '';
    const controller = Voice.attach({
      textarea: proxy,
      button: node,
      readySound: true,
      onNotConfigured: () => notify('Set up voice input in Settings'),
    });
    // Capturing: this runs before VoiceInput's own click handler on the button, so the text typed so far is the base of a new recording.
    const begin = () => { if (controller.state === 'idle') { typed = latest.current; proxy.value = ''; } };
    node.addEventListener('click', begin, true);
    const composed = () => (proxy.value ? `${typed}${typed && !/\s$/.test(typed) ? ' ' : ''}${proxy.value}` : typed);
    const copy = () => setText(composed());
    proxy.addEventListener('input', copy);
    // For the send button: end a running recording and hand back the whole text, the part spoken included.
    if (voiceRef) voiceRef.current = { recording: () => controller.state !== 'idle', finish: async () => { if (controller.finish) await controller.finish(); else controller.stop(); return composed(); } };
    return () => { node.removeEventListener('click', begin, true); proxy.removeEventListener('input', copy); if (voiceRef) voiceRef.current = null; controller.cancel(); };
  }, [Voice]);
  if (!Voice) return null;
  const label = t('Voice input');
  return <button ref={button} type="button" className="ac-mic" aria-label={label} title={label}><Icon d={ICONS.mic} /></button>;
}

// The images on the clipboard of a paste event. Some browsers list a pasted screenshot in `items` but leave `files` empty.
function pastedImages(event) {
  const data = event.clipboardData;
  if (!data) return [];
  const files = [...(data.files || [])].filter(file => IMAGE_TYPES.includes(file.type));
  if (files.length) return files;
  return [...(data.items || [])].filter(item => item.kind === 'file' && IMAGE_TYPES.includes(item.type)).map(item => item.getAsFile()).filter(Boolean);
}

function Switch({ className, label, text, checked, disabled, onChange }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={label} className={`ac-switch ${className}`} disabled={disabled} onClick={onChange}>
      <span>{text}</span><span className="ac-switch-track" aria-hidden="true"><span /></span>
    </button>
  );
}

// A menu group under the input box; the switches live in its list.
function OptionsMenu({ children }) {
  const [open, setOpen] = useState(false);
  const holder = useRef(null);
  useDismiss(open, () => setOpen(false), holder);
  return (
    <div className="ac-options" ref={holder}>
      <button type="button" className="ac-options-button" aria-haspopup="menu" aria-expanded={open} aria-label={t('Options')} title={t('Options')} onClick={() => setOpen(value => !value)}>
        <Icon d={ICONS.sliders} />
      </button>
      {open ? <div className="ac-options-list" role="group" aria-label={t('Options')}>{children}</div> : null}
    </div>
  );
}

// While the input has focus the box is two rows (the text on a full row, the buttons under it). A press on a button must not take the focus,
// or the box would fold back and move the button before the click lands.
const keepFocus = event => { if (event.target.closest && event.target.closest('button')) event.preventDefault(); };

function Composer({ store, state, agent, notify, inputRef, draft, draftIdent, tools }) {
  const [text, setText] = useState(draft ? draft.text : '');
  // The unsent message of this conversation follows it across devices and reloads (shared page state, like a terminal's draft box); sending clears it.
  const sharedDraft = useSharedDraft(draftIdent, text, setText);
  const [attachments, setAttachments] = useState([]);
  const [sending, setSending] = useState(false);
  const [expanded, setExpanded] = useState(false); // the big input box: Enter is a new line, and the message is sent with the button only
  const collapse = state.collapseKeyboard; // saved with the chat, like the translation switch
  // Keeping the microphone ready (voice-input.js) is a setting of this device, not of the chat: the switch follows it.
  const Voice = typeof window !== 'undefined' ? window.VoiceInput : undefined;
  const keepMicAvailable = Boolean(Voice && Voice.setKeepWarm && Voice.canKeepWarm && Voice.canKeepWarm());
  // Tap to translate (word-translate.js) is a setting of this device too.
  const Words = typeof window !== 'undefined' ? window.WordTranslate : undefined;
  const wordTap = useSyncExternalStore(listener => (Words ? Words.onChange(listener) : () => {}), () => Boolean(Words && Words.enabled));
  const keepMic = useSyncExternalStore(listener => (keepMicAvailable ? Voice.onKeepWarm(listener) : () => {}), () => Boolean(keepMicAvailable && Voice.keepWarm));
  const translate = state.translate; // saved with the chat: each chat keeps its own switch

  // Slash commands: while the first word of the message is being typed (/ and then the name), a menu of the commands that match is shown above the box.
  const typed = /^\/([A-Za-z][\w:.-]*)?$/.exec(text);
  const query = typed ? (typed[1] || '').toLowerCase() : null;
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuClosedFor, setMenuClosedFor] = useState(null); // the text for which Escape closed the menu
  const matches = useMemo(() => {
    if (query === null) return [];
    const list = state.commands.list;
    const lower = command => command.name.toLowerCase();
    return [...list.filter(command => lower(command).startsWith(query)), ...list.filter(command => !lower(command).startsWith(query) && lower(command).includes(query))].slice(0, 8);
  }, [state.commands.list, query]);
  useEffect(() => setMenuIndex(0), [query]);
  const menu = query === null || menuClosedFor === text ? 'none'
    : !state.commandsSupported ? (state.loaded ? 'unsupported' : 'none')
      : state.commands.status === 'error' ? 'error'
        : state.commands.status !== 'ready' ? 'loading'
          : matches.length ? 'list' : 'none';
  const chosen = Math.min(menuIndex, Math.max(0, matches.length - 1));
  const complete = command => { setText(`/${command.name} `); setMenuClosedFor(null); if (inputRef.current) inputRef.current.focus(); };
  const submitting = useRef(false);
  const voiceRef = useRef(null); // the microphone button: whether it records, and ending the recording to get the whole text
  const picker = useRef(null);
  const form = useRef(null);
  const running = state.status === 'running';
  const filled = Boolean(text.trim() || attachments.length);
  const key = mac() ? '⌘' : 'Ctrl+';

  const grow = node => {
    if (!node) return;
    if (expanded) { node.style.height = ''; return; } // the stylesheet gives the expanded box its height
    node.style.height = 'auto';
    if (!node.value) { node.style.height = ''; return; } // empty: the height the stylesheet gives one row
    node.style.height = `${Math.min(node.scrollHeight + 2, 200)}px`;
  };
  useEffect(() => grow(inputRef.current), [text, expanded]);

  // Enter sends (into the running turn when the agent takes input, otherwise it waits); Cmd/Ctrl+Enter always waits for the turn to end.
  // In the expanded box Enter is a new line, and only the send button sends.
  const placeholder = expanded ? t('Enter for a new line; use the send button to send')
    : coarse() ? t(`Message ${agent.label}`)
    : running ? (state.canSteer ? `${mac() ? '⏎ ' : 'Enter '}${t('to send,')} ${key}${mac() ? '⏎' : 'Enter'} ${t('to queue for later')}` : `${mac() ? '⏎ ' : 'Enter '}${t('to queue for later')}`)
      : `${mac() ? '⏎ ' : 'Enter '}${t('to send,')} ${t('Shift+Enter for a new line')}`;

  // Pasting an image works wherever the focus is in this chat (the message list, a button), not only inside the input box.
  const paste = useRef(null);
  useEffect(() => {
    const onPaste = event => {
      const target = event.target;
      const node = form.current;
      if (event.defaultPrevented || !node || node.offsetParent === null || !(target instanceof Element)) return;
      if (target.closest('input, textarea, select, [contenteditable]')) return; // the input box handles its own paste; other fields keep theirs
      const chat = node.closest('.agent-chat');
      const inside = chat && chat.contains(target);
      const loose = target === document.body && document.querySelectorAll('.agent-chat').length === 1;
      if (!inside && !loose) return;
      const files = pastedImages(event);
      if (files.length) { event.preventDefault(); void paste.current(files); }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  async function addFiles(files) {
    if (submitting.current) return;
    const added = [];
    for (const file of files) {
      if (IMAGE_TYPES.includes(file.type)) {
        if (file.size > MAX_IMAGE_BYTES) { notify(`${file.name || 'Image'} is larger than 8 MB`); continue; }
        const data = String(await readAs(file, 'readAsDataURL')).split(',')[1] || '';
        added.push({ kind: 'image', name: file.name || 'image', type: file.type, data });
      } else if (file.size <= MAX_FILE_CHARS) {
        try { added.push({ kind: 'file', name: file.name, text: await readAs(file, 'readAsText') }); }
        catch { notify(`Could not read ${file.name}`); }
      } else {
        notify(`${file.name} is too large (text files up to 200 KB; images up to 8 MB)`);
      }
    }
    setAttachments(current => [...current, ...added]);
  }
  paste.current = addFiles;

  async function dispatch(later) {
    const recording = Boolean(voiceRef.current && voiceRef.current.recording());
    if (submitting.current || (!recording && !text.trim() && !attachments.length)) return;
    submitting.current = true;
    setSending(true);
    try {
      // Send while recording: the recording ends first, and what was spoken up to then is sent with the rest.
      let whole = text;
      if (recording) { whole = await voiceRef.current.finish(); setText(whole); }
      const body = whole.trim();
      if (!body && !attachments.length) return;
      const message = await store.prepareMessage({
        text: body,
        images: attachments.filter(file => file.kind === 'image').map(({ name, type, data }) => ({ name, type, data })),
        files: attachments.filter(file => file.kind === 'file').map(({ name, text: content }) => ({ name, text: content })),
      }, translate);
      if (!message) return;
      // Translation can outlast the current turn; use the latest status when deciding whether to queue.
      const current = store.getState();
      if (current.status === 'running' && (later || !current.canSteer)) {
        store.enqueue(message);
        setText(''); setAttachments([]);
        if (collapse && inputRef.current) inputRef.current.blur();
      } else if (await store.send(message)) {
        setText(''); setAttachments([]);
        if (collapse && inputRef.current) inputRef.current.blur();
      }
    } catch (error) {
      notify(error.message || 'Translation failed');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  // The agent's guess at the next message: shown while the box is empty and the agent is idle. A tap sends it; the pencil puts it in the box to edit (so does Tab).
  const showSuggestion = Boolean(state.suggestion) && !running && !attachments.length;
  async function useSuggestion(send) {
    const value = state.suggestion;
    if (!value || submitting.current) return;
    if (!send) { setText(value); store.dismissSuggestion(); if (inputRef.current) inputRef.current.focus(); return; }
    submitting.current = true;
    setSending(true);
    try {
      const message = await store.prepareMessage({ text: value, images: [], files: [] }, translate);
      if (message && await store.send(message) && collapse && inputRef.current) inputRef.current.blur();
    } catch (error) {
      notify(error.message || 'Translation failed');
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  const canNow = entry => !running || state.canSteer;
  const [editing, setEditing] = useState(null); // a queued message being edited: { id, text }
  const finishEdit = save => {
    if (editing && save && !store.editQueued(editing.id, editing.text)) notify('A queued message cannot be empty; remove it instead');
    setEditing(null);
  };
  return (
    <>
    <form ref={form} className={`ac-composer${expanded ? ' expanded' : ''}`} aria-busy={sending} autoComplete="off" onPointerDown={keepFocus} onSubmit={event => { event.preventDefault(); void dispatch(false); }}>
      {menu !== 'none' ? (
        <div className="ac-commands" role={menu === 'list' ? 'listbox' : 'status'} aria-label={t('Slash commands')}>
          {menu === 'list' ? matches.map((command, index) => (
            <button type="button" role="option" aria-selected={index === chosen} key={command.name} className={`ac-command${index === chosen ? ' active' : ''}`}
              onMouseDown={event => event.preventDefault()} onClick={() => complete(command)}>
              <span className="ac-command-name" translate="no">/{command.name}{command.argumentHint ? <em> {command.argumentHint}</em> : null}</span>
              <span className="ac-command-desc" translate="no">{command.description}</span>
            </button>
          )) : <div className="ac-commands-note">{t(menu === 'loading' ? 'Loading the commands…' : menu === 'error' ? 'Could not load the commands' : `Slash commands are not available in ${agent.label} chats; the text goes to the agent as it is`)}</div>}
        </div>
      ) : null}
      {showSuggestion && !text ? (
        <div className="ac-suggestion" role="group" aria-label={t('Suggested next message')}>
          <button type="button" className="ac-suggestion-send" disabled={sending} title={t('Send this message')} onClick={() => void useSuggestion(true)}>
            <span className="ac-suggestion-label">{t('Next')}</span>
            <span className="ac-suggestion-text" translate="no">{state.suggestion}</span>
          </button>
          <button type="button" className="ac-chip-remove" disabled={sending} aria-label={t('Edit before sending')} title={t('Edit before sending (Tab)')} onClick={() => useSuggestion(false)}>✎</button>
          <button type="button" className="ac-chip-remove" aria-label={t('Dismiss the suggestion')} title={t('Dismiss the suggestion')} onClick={() => store.dismissSuggestion()}>×</button>
        </div>
      ) : null}
      {state.queue.length ? (
        <div className="ac-queue" aria-label={t('Queued')}>
          {state.queue.map(entry => (editing && editing.id === entry.id ? (
            <span className="ac-chip ac-queued ac-queued-editing" key={entry.id}>
              <input className="ac-queued-input" translate="no" autoFocus value={editing.text} aria-label={t('Edit the queued message')} maxLength={100000}
                onChange={event => setEditing({ id: entry.id, text: event.target.value })}
                onBlur={() => finishEdit(true)}
                onKeyDown={event => {
                  if (imeKey(event)) return;
                  if (event.key === 'Enter') { event.preventDefault(); finishEdit(true); }
                  else if (event.key === 'Escape') { event.preventDefault(); finishEdit(false); }
                }} />
            </span>
          ) : (
            <span className="ac-chip ac-queued" key={entry.id}>
              <span translate="no">{entry.label}</span>
              <button type="button" className="ac-chip-remove" aria-label={t('Edit the queued message')} title={t('Edit the queued message')} onClick={() => setEditing({ id: entry.id, text: entry.body.text || '' })}><Icon d={ICONS.edit} /></button>
              {canNow(entry)
                ? <button type="button" className="ac-chip-remove" aria-label={t('Send now')} title={t('Send now')} onClick={() => void store.sendQueued(entry.id)}><Icon d={ICONS.enter} /></button>
                : <button type="button" className="ac-chip-remove ac-chip-force" aria-label={t('Stop the agent and send now')} title={t('Stop the agent and send now')} onClick={() => void store.forceSend(entry.id)}><Icon d={ICONS.enter} /></button>}
              <button type="button" className="ac-chip-remove" aria-label={t('Remove from the queue')} title={t('Remove from the queue')} onClick={() => store.unqueue(entry.id)}>×</button>
            </span>
          )))}
        </div>
      ) : null}
      {attachments.length ? (
        <div className="ac-attachments">
          {attachments.map((file, index) => (
            <span className="ac-chip" key={index}>
              <span>{file.name}</span>
              <button type="button" className="ac-chip-remove" aria-label={t(`Remove ${file.name}`)} disabled={sending} onClick={() => setAttachments(current => current.filter((_, at) => at !== index))}>×</button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="ac-box">
        <button type="button" className="ac-attach" disabled={sending} aria-label={t('Attach an image or text file')} onClick={() => picker.current && picker.current.click()}><Icon d={ICONS.plus} /></button>
        <textarea
          ref={inputRef} className="ac-input" readOnly={sending} rows={1} maxLength={100000} enterKeyHint={expanded ? 'enter' : 'send'} value={text}
          placeholder={placeholder}
          aria-label={t(`Message ${agent.label}`)}
          onChange={event => setText(event.target.value)}
          onBlur={sharedDraft.blur}
          onPaste={event => {
            if (sending) return;
            const files = pastedImages(event);
            if (files.length) { event.preventDefault(); void addFiles(files); }
          }}
          onKeyDown={event => {
            if (event.key === 'Tab' && !event.shiftKey && !imeKey(event) && menu === 'none' && showSuggestion && !text) { event.preventDefault(); useSuggestion(false); return; }
            if (menu === 'list' && !imeKey(event)) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setMenuIndex(index => (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length); return; }
              if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); complete(matches[chosen]); return; }
              if (event.key === 'Escape') { event.preventDefault(); setMenuClosedFor(text); return; }
              // Enter takes the highlighted command, unless the command is already typed in full: then it sends it.
              if (event.key === 'Enter' && !event.shiftKey && !expanded && text !== `/${matches[chosen].name}`) { event.preventDefault(); complete(matches[chosen]); return; }
            }
            if (event.key !== 'Enter' || event.shiftKey || imeKey(event)) return;
            if (expanded) return; // a new line: no key sends from the expanded box
            event.preventDefault();
            void dispatch(event.metaKey || event.ctrlKey);
          }}
        />
        <button type="button" className="ac-expand" aria-pressed={expanded} aria-label={t(expanded ? 'Collapse the input box' : 'Expand the input box')} title={t(expanded ? 'Collapse the input box' : 'Expand the input box')}
          onClick={() => { setExpanded(value => !value); if (inputRef.current) inputRef.current.focus(); }}><Icon d={expanded ? ICONS.collapse : ICONS.expand} /></button>
        <Mic voiceRef={voiceRef} text={text} setText={value => { if (!submitting.current) setText(value); }} notify={notify} />
        {filled ? <button type="submit" className="ac-send" disabled={sending} aria-label={t(running && !state.canSteer ? 'Queue for later' : 'Send')}><Icon d={ICONS.up} /></button> : null}
      </div>
      <input ref={picker} type="file" multiple hidden accept={ACCEPT} onChange={event => { void addFiles([...event.target.files]); event.target.value = ''; }} />
    </form>
    {/* One row under the input box, all icons: the options menu and the access level on the left, the model, the context and the plan usage on the right. */}
    <div className="ac-foot" onPointerDown={keepFocus}>
      <OptionsMenu>
        <Switch className="ac-translate" label={t('Translate to English')} text={t('Translate')} checked={translate} disabled={sending} onChange={() => void store.setTranslate(!translate)} />
        {Words ? <Switch className="ac-word-translate" label={t('Tap an English word in a message to see what it means. It uses the translation service in the settings.')} text={t('Translate words on tap')} checked={wordTap} onChange={() => Words.setEnabled(!wordTap)} /> : null}
        <Switch className="ac-collapse" label={t('Collapse the keyboard after sending')} text={t('Collapse the keyboard after sending')} checked={collapse} onChange={() => void store.setCollapseKeyboard(!collapse)} />
        {keepMicAvailable ? <Switch className="ac-keep-mic" label={t('Keeps the microphone on so recording starts faster. The browser shows its microphone indicator, and other audio on the device may be affected.')} text={t('Keep the microphone ready')} checked={keepMic} onChange={() => Voice.setKeepWarm(!keepMic)} /> : null}
      </OptionsMenu>
      {tools}
    </div>
    </>
  );
}

// The agent's mark (Claude's glyph, the OpenAI logo for Codex) is drawn by agent-chat.js, which the pages load before this bundle.
function AgentIcon({ agent }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current && typeof AgentChat !== 'undefined') ref.current.replaceChildren(AgentChat.icon(agent)); }, [agent]);
  return <span ref={ref} className={`ac-badge ${agent}`} aria-hidden="true" />;
}

// Closes a popover when the person clicks elsewhere or presses Escape.
function useDismiss(open, close, ref) {
  useEffect(() => {
    if (!open) return undefined;
    const away = event => { if (ref.current && !ref.current.contains(event.target)) close(); };
    const escape = event => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', escape); };
  }, [open]);
}

// The model and thinking effort in the footer; it opens a list of both. A choice applies from the next message.
function ModelPicker({ store, state }) {
  const [open, setOpen] = useState(false);
  const holder = useRef(null);
  useDismiss(open, () => setOpen(false), holder);
  const shown = [modelName(state.model), capitalize(state.effort)].filter(Boolean).join(' ');
  const label = (
    <>
      <span className="ac-model-name" translate="no">{modelName(state.model) || t('Model')}</span>
      {state.effort ? <span className="ac-model-effort" title={t('Thinking effort')}>{t(capitalize(state.effort))}</span> : null}
    </>
  );
  if (!state.canChoose) return shown ? <span className="ac-model" role="img" aria-label={shown} title={shown}>{label}</span> : null;
  const { status, list } = state.models;
  const selected = list.find(entry => entry.value === state.choice.model) || list[0];
  const efforts = selected ? selected.efforts : [];
  const pick = entry => {
    // An effort the new model does not offer goes back to its default.
    const keep = !state.choice.effort || entry.efforts.includes(state.choice.effort);
    void store.choose({ model: entry.value, ...(keep ? {} : { effort: '' }) });
  };
  return (
    <div className="ac-picker-holder" ref={holder}>
      <button type="button" className="ac-model ac-picker-button" aria-haspopup="menu" aria-expanded={open} translate="no" aria-label={shown || t('Model')} title={shown || t('Model')}
        onClick={() => { setOpen(value => !value); void store.loadModels(); }}>
        {label}
      </button>
      {open ? (
        <div className="ac-picker" role="menu" aria-label={t('Model')}>
          {status === 'loading' || status === 'idle' ? <p className="ac-picker-note">{t('Loading…')}</p> : null}
          {status === 'error' ? <p className="ac-picker-note">{t('Could not load the models')} <button type="button" className="ac-link" onClick={() => { void store.loadModels(); }}>{t('Retry')}</button></p> : null}
          {list.length ? (
            <>
              <div className="ac-picker-title">{t('Model')}</div>
              <div className="ac-picker-list">
                {list.map(entry => (
                  <button type="button" role="menuitemradio" aria-checked={entry.value === (selected && selected.value)} key={entry.value || 'default'} className="ac-picker-item" onClick={() => pick(entry)}>
                    <span className="ac-picker-name">{entry.value ? entry.label : t(entry.label)}</span>
                    {entry.description ? <span className="ac-picker-desc" translate="no">{entry.description}</span> : null}
                  </button>
                ))}
              </div>
              {efforts.length ? (
                <>
                  <div className="ac-picker-title">{t('Thinking effort')}</div>
                  <div className="ac-picker-efforts">
                    {['', ...efforts].map(effort => (
                      <button type="button" role="menuitemradio" aria-checked={effort === state.choice.effort} key={effort || 'default'} className="ac-picker-effort" onClick={() => void store.choose({ effort })}>
                        {effort ? t(capitalize(effort)) : t('Default')}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              <p className="ac-picker-note">{t('Applies from the next message')}</p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// What is left of the plan windows (5 hours, 7 days) as one small unit: per window a bar for the usage left and a bar for the time left before it resets, standing
// upright. A click opens a floating window with the numbers in words and a button that reads the usage again.
function Limits({ limits, context, onRefresh }) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const holder = useRef(null);
  useDismiss(open, () => setOpen(false), holder);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  const shown = visibleLimits(limits, now);
  // The context window is the first bar of the unit: how much of it the conversation fills (the plan bars show what is left); it turns amber and red as the window runs out.
  const fill = context && context.window ? Math.min(1, Math.max(0, context.used / context.window)) : null;
  if (!shown.length && fill === null) return null;
  const contextText = fill === null ? '' : t(`Context: ${Math.round(fill * 100)}% used (${tokens(context.used)} of ${tokens(context.window)} tokens)`);
  const summary = [contextText, ...shown.map(entry => { const { left, reset } = limitText(entry, now); return `${entry.label}: ${left}%${reset ? ` · ${reset}` : ''}`; })].filter(Boolean).join('  ');
  const low = shown.some(entry => 100 - entry.usedPercent <= 10);
  return (
    <div className="ac-limits-holder" ref={holder}>
      <button type="button" className={`ac-limits${busy ? ' busy' : ''}${low ? ' low' : ''}`} translate="no" aria-haspopup="dialog" aria-expanded={open} aria-label={summary} title={summary} onClick={() => setOpen(value => !value)}>
        {fill !== null ? (
          <span className={`ac-limit ac-context${fill >= 0.92 ? ' full' : fill >= 0.8 ? ' high' : ''}`} data-context={Math.round(fill * 100)}>
            <span className="ac-bar"><i style={{ height: `${Math.round(fill * 100)}%` }} /></span>
          </span>
        ) : null}
        {shown.map(entry => {
          const bars = limitBars(entry, now);
          return (
            <span className={`ac-limit${100 - entry.usedPercent <= 10 ? ' low' : ''}`} key={entry.id}>
              <span className="ac-bar ac-bar-usage"><i style={{ height: `${Math.round(bars.usage * 100)}%` }} /></span>
              <span className="ac-bar ac-bar-time"><i style={{ height: `${Math.round(bars.time * 100)}%` }} /></span>
            </span>
          );
        })}
      </button>
      {open ? (
        <div className="ac-limits-pop" role="dialog" aria-label={t('Usage')} translate="no">
          <div className="ac-picker-title">{t('Usage')}</div>
          {fill !== null ? <p className={`ac-limit-line ac-context-line${fill >= 0.8 ? ' low' : ''}`}>{contextText}</p> : null}
          {shown.map(entry => {
            const { left, reset } = limitText(entry, now);
            return <p className={`ac-limit-line${100 - entry.usedPercent <= 10 ? ' low' : ''}`} key={entry.id}>{t(`${entry.label} limit: ${left}% left${reset ? `, resets in ${reset}` : ''}`)}</p>;
          })}
          {shown.length ? <p className="ac-picker-note">{t('Left bar: usage left. Right bar: time left.')}</p> : null}
          {shown.length ? <button type="button" className="ac-limits-refresh" disabled={busy} onClick={() => { setBusy(true); Promise.resolve(onRefresh()).finally(() => setBusy(false)); }}>{t(busy ? 'Refreshing…' : 'Refresh usage')}</button> : null}
        </div>
      ) : null}
    </div>
  );
}

// The title with a menu: rename the chat, or close it.
function TitleMenu({ title, store, onClose }) {
  const [open, setOpen] = useState(false);
  const holder = useRef(null);
  useDismiss(open, () => setOpen(false), holder);
  const rename = async () => {
    setOpen(false);
    const next = window.prompt(t('Rename chat'), title);
    if (next && next.trim() && next.trim() !== title) await store.rename(next.trim());
  };
  return (
    <div className="ac-titlebar" ref={holder}>
      <button type="button" className="ac-title-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className="ac-title">{title}</span>
        <Icon d={ICONS.chevron} />
      </button>
      {open ? (
        <div className="ac-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => void rename()}>{t('Rename…')}</button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); if (onClose) onClose(); }}>{t('Close chat')}</button>
        </div>
      ) : null}
    </div>
  );
}

// ── The view ──
// The access level as an icon; it opens a list like the model's (name and what it means), and a choice applies at once.
const MODE_ICONS = { ask: 'shield', edits: 'edit', plan: 'list', readonly: 'lock', write: 'edit', full: 'bolt' };
const MODE_HELP = {
  ask: 'Asks before it changes anything', edits: 'Edits files without asking, asks for the rest', plan: 'Only plans, changes nothing',
  readonly: 'Reads only, changes nothing', write: 'Changes files in the working folder, asks for the rest', full: 'Acts without asking',
};
function ModeButton({ agent, mode, onPick }) {
  const [open, setOpen] = useState(false);
  const holder = useRef(null);
  useDismiss(open, () => setOpen(false), holder);
  const label = t((agent.modes.find(([value]) => value === mode) || [mode, mode])[1]);
  return (
    <div className={`ac-mode-holder ac-mode-${mode}`} ref={holder}>
      <button type="button" className="ac-mode-label" aria-haspopup="menu" aria-expanded={open} aria-label={`${t('Access level')}: ${label}`} title={label} onClick={() => setOpen(value => !value)}>
        <Icon d={ICONS[MODE_ICONS[mode] || 'shield']} />
      </button>
      {open ? (
        <div className="ac-picker ac-mode-picker" role="menu" aria-label={t('Access level')}>
          <div className="ac-picker-title">{t('Access level')}</div>
          <div className="ac-picker-list">
            {agent.modes.map(([value, text]) => (
              <button type="button" role="menuitemradio" aria-checked={value === mode} key={value} className="ac-picker-item ac-mode-item" data-mode={value} onClick={() => { setOpen(false); if (value !== mode) void onPick(value); }}>
                <span className="ac-picker-name">{t(text)}</span>
                {MODE_HELP[value] ? <span className="ac-picker-desc">{t(MODE_HELP[value])}</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// "Main" and one tab per sub-agent, with a dot for its state; the open view is highlighted. Switching only changes what is shown.
function SubAgentTabs({ agents, view, onPick }) {
  return (
    <nav className="ac-subagents" aria-label={t('Agents')}>
      <button type="button" className={`ac-subagent${view ? '' : ' current'}`} aria-current={view ? undefined : 'true'} data-view="" onClick={() => onPick('')}>{t('Main')}</button>
      {agents.map(agent => (
        <button type="button" key={agent.id} className={`ac-subagent${view === agent.id ? ' current' : ''}`} aria-current={view === agent.id ? 'true' : undefined} data-view={agent.id} title={agent.name} onClick={() => onPick(agent.id)}>
          <span className={`ac-subagent-dot ${agent.status}`} aria-hidden="true" />
          <span className="ac-subagent-name" translate="no">{agent.name}</span>
          <span className="ac-subagent-state">{t(agent.status === 'running' ? 'Running' : agent.status === 'error' ? 'Failed' : 'Done')}</span>
        </button>
      ))}
    </nav>
  );
}

// `hostTabs`: the page that holds the chat lists the sub-agents itself (the phone sidebar), so the tab row is not drawn; `onViews` tells it the list and the open view.
export const Chat = React.forwardRef(function Chat({ store, agent, conversation, onClose, notify, onOpenChat = () => {}, draft = null, draftIdent = null, hostTabs = false, onViews = () => {} }, ref) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const [view, setView] = useState('');
  const agents = useMemo(() => subAgents(state.items), [state.items]);
  const current = view && agents.some(agent => agent.id === view) ? view : ''; // a view that is gone (/clear) falls back to the main agent
  useEffect(() => { onViews({ agents, view: current }); }, [agents, current]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onViews({ agents: [], view: '' }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const messages = useMemo(() => toMessages(viewItems(state.items, current)), [state.items, current]);
  const subContext = useMemo(() => ({ known: new Set(agents.map(agent => agent.id)), open: setView }), [agents]);
  const footerContext = useMemo(() => ({
    footers: new Map(messages.filter(message => message.footer).map(message => [message.id, message.footer])),
    lastId: messages.length ? messages[messages.length - 1].id : '',
    running: state.status === 'running', canFork: state.canFork, notify,
    fork: async itemId => { const result = await store.fork(itemId); if (result) onOpenChat(result.conversation, { draft: result.draft }); },
    newChat: async () => { const created = await store.newChat(); if (created) onOpenChat(created, {}); },
  }), [messages, state.status, state.canFork, store, notify, onOpenChat]);
  const inputRef = useRef(null);
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current && inputRef.current.focus(), setView }), []);
  const runtime = useExternalStoreRuntime({
    messages,
    isRunning: state.status === 'running',
    convertMessage: message => message,
    // The composer posts to our own API and the new item arrives over SSE, so nothing is appended here.
    onNew: async () => {},
  });

  const changeMode = async next => {
    if (next === 'full' && !(window.H5UI && await window.H5UI.confirm({ title: t('Allow full access?'), body: [t('Full access lets the agent act without asking.')], confirmLabel: t('Allow') }))) return;
    await store.setMode(next);
  };

  return (
    <section className={`agent-chat ${conversation.agent}`} aria-label={t(`${agent.label} chat`)} translate="no">
      <header className="ac-head">
        <button type="button" className="ac-back" aria-label={t('Close chat')} onClick={() => onClose && onClose()}>←</button>
        <AgentIcon agent={conversation.agent} />
        <TitleMenu title={state.title} store={store} onClose={onClose} />
      </header>
      {agents.length && !hostTabs ? <SubAgentTabs agents={agents} view={current} onPick={setView} /> : null}
      <AssistantRuntimeProvider runtime={runtime}><SubAgentContext.Provider value={subContext}><FooterContext.Provider value={footerContext}>
        <ThreadPrimitive.Root className="ac-thread">
          <ThreadPrimitive.Viewport className="ac-messages" role="log" aria-live="polite" scrollToBottomOnInitialize>
            <div className="ac-list"><ThreadPrimitive.Messages components={MESSAGES} /></div>
            <div className="ac-requests">{state.pending.map(request => <Request key={request.id} request={request} store={store} agent={agent} composer={() => {
              // The text in the box, except while it is being sent (it is cleared only when the server has answered, and the card may come first).
              const node = inputRef.current;
              const form = node && node.closest('form');
              return node ? { node, text: form && form.getAttribute('aria-busy') === 'true' ? '' : node.value } : null;
            }} />)}</div>
          </ThreadPrimitive.Viewport>
          {/* Shown (not disabled) while the list is not scrolled to its end; the count is what waits for the person below. */}
          <ThreadPrimitive.ScrollToBottom className="ac-jump" aria-label={t('Jump to latest')} title={t('Jump to latest')}>
            <Icon d={ICONS.down} />
            {waitingCount(state.pending) ? <span className="ac-jump-badge" aria-label={t(`${waitingCount(state.pending)} waiting for you`)}>{badgeText(waitingCount(state.pending))}</span> : null}
          </ThreadPrimitive.ScrollToBottom>
        </ThreadPrimitive.Root>
      </FooterContext.Provider></SubAgentContext.Provider></AssistantRuntimeProvider>
      {current ? (
        <div className="ac-subagent-note" role="note">
          <span>{t('This is a sub-agent. You can only read it here.')}</span>
          <button type="button" onClick={() => setView('')}>{t('Back to the main agent')}</button>
        </div>
      ) : null}
      <div className="ac-composer-holder" style={{ display: current ? 'none' : 'contents' }}> {/* kept mounted so a draft survives a look at a sub-agent */}
      <Composer store={store} state={state} agent={agent} notify={notify} inputRef={inputRef} draft={draft} draftIdent={draftIdent} tools={(
        <>
          <ModeButton agent={agent} mode={state.mode} onPick={changeMode} />
          <RunButton state={state} store={store} />
          <span className="ac-status">
            <ModelPicker store={store} state={state} />
            <Limits limits={state.limits} context={state.context} onRefresh={() => store.refreshLimits()} />
          </span>
        </>
      )} />
      </div>
    </section>
  );
});
