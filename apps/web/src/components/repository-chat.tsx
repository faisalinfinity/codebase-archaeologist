'use client';

import {
  ArrowUp,
  ChevronDown,
  CircleDot,
  FileCode,
  GitCommitHorizontal,
  GitPullRequest,
  Pencil,
  Pickaxe,
  RefreshCw,
  Square,
  SquarePen,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import type { ChatCitationDto, ChatMessageDto, ChatSessionDto } from '@archaeologist/shared';

import { CopyButton } from '@/components/chat/copy-button';
import { MarkdownMessage, citationHref, citationLabel } from '@/components/chat/markdown-message';
import { cn } from '@/lib/utils';

type StreamEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      sessionId: string;
      userMessageId: string;
      assistantMessageId: string;
      answer: string;
      citations: ChatCitationDto[];
    }
  | { type: 'error'; message: string };

type DisplayMessage = ChatMessageDto & {
  /** Only on screen: a stopped reply is never saved, so it cannot be a replace target. */
  unsaved?: boolean;
  stopped?: 'new' | 'replace';
  /** On an unsaved question from a stopped replace: the saved message it was replacing. */
  replaces?: string;
};

/** A send either appends, or replaces the conversation from `truncateAt` onwards. */
interface SendRequest {
  text: string;
  truncateAt: number | null;
}

const SUGGESTIONS = [
  'Give me an overview of how this repository is structured.',
  'Where is the main entry point, and what happens at startup?',
  'How is data stored and accessed?',
  'Which parts look riskiest to change?',
];

const STICKY_THRESHOLD_PX = 160;

function chatMessage(
  id: string,
  role: 'user' | 'assistant',
  content: string,
  sessionId: string,
  citations: ChatCitationDto[] = [],
): ChatMessageDto {
  return {
    id,
    sessionId,
    role,
    content,
    citations,
    provider: null,
    model: null,
    tokenUsage: null,
    createdAt: new Date().toISOString(),
  };
}

/** Grows a textarea with its content, up to its CSS max height. */
function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const textarea = ref.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [ref, value]);
}

const actionButtonClass =
  'inline-flex items-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';

const hoverActionsClass =
  'flex items-center gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100';

function AssistantAvatar() {
  return (
    <div
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-card text-primary"
    >
      <Pickaxe className="size-4" />
    </div>
  );
}

function CitationIcon({ kind }: { kind: ChatCitationDto['kind'] }) {
  const className = 'size-3.5 shrink-0';
  if (kind === 'commit') return <GitCommitHorizontal className={className} />;
  if (kind === 'pull_request') return <GitPullRequest className={className} />;
  if (kind === 'issue') return <CircleDot className={className} />;
  return <FileCode className={className} />;
}

function Sources({
  citations,
  repositoryId,
}: {
  citations: ChatCitationDto[];
  repositoryId: string;
}) {
  if (citations.length === 0) return null;
  return (
    <details className="group/sources mt-3">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground [&::-webkit-details-marker]:hidden">
        {citations.length} {citations.length === 1 ? 'source' : 'sources'}
        <ChevronDown className="size-3.5 transition-transform group-open/sources:rotate-180" />
      </summary>
      <ul className="mt-2 flex flex-col gap-1">
        {citations.map((citation) => {
          const external = Boolean(citation.kind && citation.kind !== 'source');
          const content = (
            <>
              <span className="w-7 shrink-0 font-mono text-[11px] text-primary">{citation.id}</span>
              <CitationIcon kind={citation.kind} />
              <span className="truncate">{citationLabel(citation)}</span>
            </>
          );
          const className =
            'flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground';
          return (
            <li key={citation.id}>
              {external ? (
                <a href={citation.githubUrl} target="_blank" rel="noreferrer" className={className}>
                  {content}
                </a>
              ) : (
                <Link href={citationHref(citation, repositoryId)} className={className}>
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function TypingIndicator() {
  return (
    <div className="flex items-center gap-3 py-1.5 text-sm text-muted-foreground">
      <span className="flex gap-1" aria-hidden>
        <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
        <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
        <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground" />
      </span>
      Reading indexed source…
    </div>
  );
}

function UserBubble({ children }: { children: React.ReactNode }) {
  return (
    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-secondary px-5 py-2.5 text-[15px] leading-7">
      {children}
    </div>
  );
}

function UserMessage({
  content,
  canEdit,
  onResend,
}: {
  content: string;
  canEdit: boolean;
  onResend: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(content);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  useAutosize(editorRef, editing ? draft : '');

  function startEditing() {
    setDraft(content);
    setEditing(true);
  }

  function submit() {
    if (draft.trim().length < 2) return;
    setEditing(false);
    onResend(draft);
  }

  if (editing) {
    return (
      <div className="flex justify-end">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="w-full max-w-[85%] rounded-3xl bg-secondary p-3"
        >
          <label className="sr-only" htmlFor="chat-edit">
            Edit message
          </label>
          <textarea
            ref={editorRef}
            id="chat-edit"
            autoFocus
            value={draft}
            maxLength={2000}
            rows={1}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={(event) => {
              const end = event.currentTarget.value.length;
              event.currentTarget.setSelectionRange(end, end);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setEditing(false);
              } else if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit();
              }
            }}
            className="max-h-72 w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-7 text-foreground focus:outline-none"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-full border border-border px-4 py-1.5 text-sm transition-colors hover:bg-background/40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canEdit || draft.trim().length < 2}
              className="rounded-full bg-foreground px-4 py-1.5 text-sm font-medium text-background transition-opacity hover:opacity-80 disabled:opacity-30"
            >
              Send
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="group flex flex-col items-end gap-1">
      <UserBubble>{content}</UserBubble>
      <div className={hoverActionsClass}>
        <CopyButton text={content} label="Copy message" />
        <button
          type="button"
          onClick={startEditing}
          disabled={!canEdit}
          aria-label="Edit message"
          title="Edit message"
          className={actionButtonClass}
        >
          <Pencil className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function RepositoryChat({
  repositoryId,
  initialSessionId,
  initialMessages,
  sessions,
  aiConfigured,
}: {
  repositoryId: string;
  initialSessionId: string | null;
  initialMessages: ChatMessageDto[];
  sessions: ChatSessionDto[];
  aiConfigured: boolean;
}) {
  const router = useRouter();
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [messages, setMessages] = useState<DisplayMessage[]>(initialMessages);
  const [question, setQuestion] = useState('');
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [partial, setPartial] = useState('');
  const [error, setError] = useState<{ message: string; retry: SendRequest } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stickToBottom = useRef(true);

  const busy = pendingQuestion !== null;
  const canSend = aiConfigured && !busy && question.trim().length >= 2;

  useAutosize(textareaRef, question);

  const scrollToBottom = useCallback(() => {
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'instant' });
  }, []);

  // Follow the answer as it streams, unless the reader has scrolled up.
  useEffect(() => {
    function onScroll() {
      const distance =
        document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      stickToBottom.current = distance < STICKY_THRESHOLD_PX;
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (stickToBottom.current) scrollToBottom();
  }, [messages, partial, pendingQuestion, scrollToBottom]);

  useEffect(() => {
    if (initialMessages.length > 0) scrollToBottom();
    return () => abortRef.current?.abort();
  }, [initialMessages.length, scrollToBottom]);

  async function send({ text, truncateAt }: SendRequest) {
    const submitted = text.trim();
    if (submitted.length < 2 || busy || !aiConfigured) return;

    const previous = messages;
    const kept = truncateAt === null ? messages : messages.slice(0, truncateAt);
    // The first saved question being replaced; the server supersedes it and everything
    // after it. A stopped (unsaved) question has nothing saved, unless it was itself
    // replacing a saved one, which is then still the turn to replace.
    const target =
      truncateAt === null
        ? undefined
        : messages
            .slice(truncateAt)
            .find((message) => message.role === 'user' && (!message.unsaved || message.replaces));
    const replaceFromMessageId = target?.unsaved ? target.replaces : target?.id;
    const mode = replaceFromMessageId ? 'replace' : 'new';

    const controller = new AbortController();
    abortRef.current = controller;
    stickToBottom.current = true;
    setMessages(kept);
    setPendingQuestion(submitted);
    if (truncateAt === null) setQuestion('');
    setPartial('');
    setError(null);
    let streamed = '';
    try {
      const response = await fetch(`/api/repositories/${repositoryId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: submitted,
          ...(sessionId ? { sessionId } : {}),
          ...(replaceFromMessageId ? { replaceFromMessageId } : {}),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? 'Could not start an answer.');
      }
      if (!response.body) throw new Error('Answer stream was unavailable.');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let completed = false;
      for (;;) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame
            .split('\n')
            .find((line) => line.startsWith('data:'))
            ?.slice(5)
            .trim();
          if (data) {
            const item = JSON.parse(data) as StreamEvent;
            if (item.type === 'delta') {
              streamed += item.text;
              setPartial(streamed);
            }
            if (item.type === 'error') throw new Error(item.message);
            if (item.type === 'done') {
              completed = true;
              setMessages((current) => [
                ...current,
                chatMessage(item.userMessageId, 'user', submitted, item.sessionId),
                chatMessage(
                  item.assistantMessageId,
                  'assistant',
                  item.answer,
                  item.sessionId,
                  item.citations,
                ),
              ]);
              setPartial('');
              setSessionId(item.sessionId);
              router.replace(`/repositories/${repositoryId}/chat?session=${item.sessionId}`, {
                scroll: false,
              });
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
        if (done) break;
      }
      if (!completed) throw new Error('Answer stream ended early.');
    } catch (caught) {
      if (controller.signal.aborted) {
        // Keep what was generated so far, like a stopped reply; the server saves nothing.
        const local = sessionId ?? 'unsaved';
        setMessages((current) => [
          ...current,
          {
            ...chatMessage(crypto.randomUUID(), 'user', submitted, local),
            unsaved: true,
            replaces: replaceFromMessageId,
          },
          {
            ...chatMessage(crypto.randomUUID(), 'assistant', streamed, local),
            unsaved: true,
            stopped: mode,
          },
        ]);
      } else {
        // Nothing changed server-side, so show the conversation exactly as it was.
        setMessages(previous);
        setError({
          message: caught instanceof Error ? caught.message : 'Could not answer the question.',
          retry: { text: submitted, truncateAt },
        });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setPendingQuestion(null);
      setPartial('');
      if (truncateAt === null) textareaRef.current?.focus();
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) void send({ text: question, truncateAt: null });
    }
  }

  const empty = messages.length === 0 && !busy;
  const lastIndex = messages.length - 1;

  return (
    <div className="grid gap-6 md:grid-cols-[240px_1fr]">
      <aside className="flex flex-col gap-3 md:sticky md:top-6 md:max-h-[calc(100vh-3rem)] md:self-start">
        <Link
          href={`/repositories/${repositoryId}/chat`}
          className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium transition-colors hover:bg-secondary"
        >
          <SquarePen className="size-4" />
          New chat
        </Link>
        {sessions.length > 0 ? (
          <h2 className="px-2 pt-2 text-xs font-medium text-muted-foreground">Recent chats</h2>
        ) : null}
        <nav className="flex flex-col gap-0.5 overflow-y-auto text-sm" aria-label="Chat sessions">
          {sessions.map((session) => (
            <Link
              key={session.id}
              href={`/repositories/${repositoryId}/chat?session=${session.id}`}
              aria-current={session.id === sessionId ? 'page' : undefined}
              className={cn(
                'truncate rounded-lg px-3 py-2 transition-colors hover:bg-secondary',
                session.id === sessionId ? 'bg-secondary text-foreground' : 'text-muted-foreground',
              )}
            >
              {session.title ?? 'Untitled chat'}
            </Link>
          ))}
        </nav>
      </aside>

      <section className="flex min-h-[calc(100vh-12rem)] min-w-0 flex-col">
        {!aiConfigured ? (
          <p className="mx-auto mb-6 w-full max-w-3xl rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
            Add your provider in{' '}
            <Link href="/settings/ai" className="text-foreground underline underline-offset-2">
              AI settings
            </Link>{' '}
            to enable answers. Source search remains available.
          </p>
        ) : null}

        <div
          role="log"
          aria-live="polite"
          aria-busy={busy}
          aria-label="Conversation"
          className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 pb-8"
        >
          {empty ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-6 py-16 text-center">
              <AssistantAvatar />
              <h2 className="text-2xl font-semibold tracking-tight">
                What do you want to know about this repository?
              </h2>
              <div className="grid w-full gap-2 sm:grid-cols-2">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    disabled={!aiConfigured}
                    onClick={() => void send({ text: suggestion, truncateAt: null })}
                    className="rounded-xl border border-border px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {messages.map((message, index) =>
            message.role === 'user' ? (
              <UserMessage
                key={message.id}
                content={message.content}
                canEdit={aiConfigured && !busy}
                onResend={(text) => void send({ text, truncateAt: index })}
              />
            ) : (
              <div key={message.id} className="group flex gap-4">
                <AssistantAvatar />
                <div className="min-w-0 flex-1 pt-0.5">
                  {message.content ? (
                    <MarkdownMessage
                      content={message.content}
                      citations={message.citations}
                      repositoryId={repositoryId}
                    />
                  ) : null}
                  {message.stopped ? (
                    <p className="mt-2 text-xs italic text-muted-foreground">
                      {message.stopped === 'replace'
                        ? 'Stopped. The saved chat still has the previous reply.'
                        : 'Stopped. This reply wasn’t saved to the chat history.'}
                    </p>
                  ) : null}
                  <Sources citations={message.citations} repositoryId={repositoryId} />
                  <div className={cn('mt-2', hoverActionsClass)}>
                    {message.content ? (
                      <CopyButton text={message.content} label="Copy answer" />
                    ) : null}
                    {index === lastIndex && messages[index - 1]?.role === 'user' ? (
                      <button
                        type="button"
                        onClick={() =>
                          void send({
                            text: messages[index - 1]!.content,
                            truncateAt: index - 1,
                          })
                        }
                        disabled={!aiConfigured || busy}
                        aria-label="Regenerate answer"
                        title="Regenerate answer"
                        className={actionButtonClass}
                      >
                        <RefreshCw className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ),
          )}

          {pendingQuestion ? (
            <>
              <div className="flex justify-end">
                <UserBubble>{pendingQuestion}</UserBubble>
              </div>
              <div className="flex gap-4">
                <AssistantAvatar />
                <div className="min-w-0 flex-1 pt-0.5">
                  {partial ? (
                    <MarkdownMessage
                      content={partial}
                      citations={[]}
                      repositoryId={repositoryId}
                      streaming
                    />
                  ) : (
                    <TypingIndicator />
                  )}
                </div>
              </div>
            </>
          ) : null}
          <div ref={bottomRef} />
        </div>

        <div className="sticky bottom-0 bg-gradient-to-t from-background from-70% to-transparent pb-4 pt-6">
          <div className="mx-auto w-full max-w-3xl">
            {error ? (
              <div
                role="alert"
                className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive"
              >
                <span>{error.message}</span>
                <button
                  type="button"
                  onClick={() => void send(error.retry)}
                  disabled={!aiConfigured || busy}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-destructive/40 px-3 py-1 text-xs font-medium transition-colors hover:bg-destructive/20 disabled:opacity-40"
                >
                  <RefreshCw className="size-3" />
                  Retry
                </button>
              </div>
            ) : null}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send({ text: question, truncateAt: null });
              }}
              className="flex items-end gap-2 rounded-3xl border border-input bg-card py-2 pl-5 pr-2 shadow-lg shadow-black/20 transition-colors focus-within:border-ring/60"
            >
              <label className="sr-only" htmlFor="chat-question">
                Ask about this repository
              </label>
              <textarea
                ref={textareaRef}
                id="chat-question"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={onKeyDown}
                maxLength={2000}
                rows={1}
                disabled={!aiConfigured}
                placeholder={
                  aiConfigured
                    ? 'Ask anything about this repository'
                    : 'Configure AI to ask questions'
                }
                className="max-h-52 min-h-10 flex-1 resize-none bg-transparent py-2 text-[15px] leading-6 text-foreground placeholder:text-muted-foreground focus:outline-none disabled:cursor-not-allowed"
              />
              {busy ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  aria-label="Stop generating"
                  title="Stop generating"
                  className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Square className="size-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!canSend}
                  aria-label="Send message"
                  title="Send message"
                  className="flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30"
                >
                  <ArrowUp className="size-4" />
                </button>
              )}
            </form>
            <p className="mt-2 text-center text-xs text-muted-foreground">
              Answers cite indexed source. Check important details before relying on them.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
