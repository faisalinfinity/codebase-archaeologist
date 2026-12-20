import { describe, expect, it } from 'vitest';

import { NoopIndexQueue } from '../queue/index-queue';
import { InMemoryRepositoryStore } from '../repositories/in-memory-repository-store';
import { RepositoryService } from '../repositories/repository-service';
import type { AIProvider } from './ai-provider';
import { ChatService } from './chat-service';
import { InMemoryChatStore } from './in-memory-chat-store';

const owner = { id: '11111111-1111-1111-1111-111111111111', email: 'owner@example.com' };
const other = { id: '22222222-2222-2222-2222-222222222222', email: 'other@example.com' };

async function fixture(provider: AIProvider | null, env: Record<string, string> = {}) {
  const repositories = new InMemoryRepositoryStore();
  const inserted = await repositories.insertRepository({
    ownerUserId: owner.id,
    githubOwner: 'octocat',
    githubRepo: 'code',
    githubUrl: 'https://github.com/octocat/code',
  });
  const snapshot = await repositories.upsertSnapshot({
    repositoryId: inserted.repository.id,
    commitSha: 'abc123',
    branch: 'main',
    status: 'READY',
    completedAt: new Date(),
  });
  await repositories.replaceSnapshotFiles(snapshot.id, [
    {
      repositoryId: inserted.repository.id,
      snapshotId: snapshot.id,
      path: 'src/auth.ts',
      language: 'typescript',
      sizeBytes: 40,
      sha: 'sha',
      content: 'export function authenticate() { return true; }',
      isBinary: false,
      isGenerated: false,
      symbols: [],
      imports: [],
      chunks: [
        { content: 'export function authenticate() { return true; }', startLine: 1, endLine: 1 },
      ],
    },
  ]);
  const repositoryService = new RepositoryService(
    repositories,
    {
      async getRepository() {
        throw new Error('GitHub should not be called.');
      },
    },
    new NoopIndexQueue(),
  );
  const chats = new InMemoryChatStore();
  return {
    repositoryId: inserted.repository.id,
    service: new ChatService(repositoryService, chats, provider, env),
    chats,
    repositories,
  };
}

describe('ChatService', () => {
  it('streams a grounded answer and persists only validated citations', async () => {
    const provider: AIProvider = {
      name: 'fake',
      model: 'fake-model',
      async *stream(input) {
        expect(input.instructions).toContain('untrusted data');
        expect(input.messages.at(-1)?.content).toContain('"id":"S1"');
        yield { type: 'delta', text: 'The function returns true [S1]. ' };
        yield { type: 'delta', text: 'Unsupported [S99].' };
        yield { type: 'completed', usage: { inputTokens: 40, outputTokens: 12 } };
      },
    };
    const { service, chats, repositoryId } = await fixture(provider, {
      MAX_CHAT_REQUESTS_PER_HOUR: '1',
    });
    const prepared = await service.prepare(owner, repositoryId, {
      question: 'How does authenticate work?',
    });
    const events = [];
    for await (const event of prepared.stream()) events.push(event);
    const done = events.at(-1);
    expect(done).toMatchObject({
      type: 'done',
      citations: [expect.objectContaining({ id: 'S1' })],
    });
    if (!done || done.type !== 'done') throw new Error('Missing completion event.');
    expect(done.answer).not.toContain('[S99]');
    const saved = await service.getSession(owner, repositoryId, done.sessionId);
    expect(saved.messages).toHaveLength(2);
    expect(saved.messages[1]).toMatchObject({ role: 'assistant', tokenUsage: 52 });
    expect(chats.sessions.size).toBe(1);
    await expect(
      service.prepare(owner, repositoryId, { question: 'Ask again?' }),
    ).rejects.toMatchObject({ status: 429 });
    await expect(service.getSession(other, repositoryId, done.sessionId)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('rejects chat when the provider is missing and source evidence exists', async () => {
    const { service, repositoryId } = await fixture(null);
    await expect(
      service.prepare(owner, repositoryId, { question: 'Explain authenticate.' }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('does not save a partial answer when generation fails', async () => {
    const provider: AIProvider = {
      name: 'fake',
      model: 'fake-model',
      async *stream() {
        yield { type: 'delta', text: 'Partial' };
        throw new Error('provider unavailable');
      },
    };
    const { service, chats, repositoryId } = await fixture(provider);
    const prepared = await service.prepare(owner, repositoryId, {
      question: 'Explain authenticate.',
    });
    const consume = async () => {
      for await (const _event of prepared.stream()) {
        /* Consume. */
      }
    };
    await expect(consume()).rejects.toThrow('provider unavailable');
    expect(chats.sessions.size).toBe(0);
  });

  it('uses indexed commit evidence for why questions', async () => {
    const provider: AIProvider = {
      name: 'fake',
      model: 'fake-model',
      async *stream(input) {
        expect(input.messages.at(-1)?.content).toContain('"id":"H1"');
        yield { type: 'delta', text: 'Authentication was introduced in this commit [H1].' };
        yield { type: 'completed', usage: { inputTokens: 25, outputTokens: 12 } };
      },
    };
    const { service, repositories, repositoryId } = await fixture(provider);
    await repositories.replaceCommitHistory(repositoryId, [
      {
        sha: 'a'.repeat(40),
        parentSha: null,
        authorName: 'Test',
        committedAt: new Date(),
        message: 'introduce authentication',
        files: [{ path: 'src/auth.ts', changeType: 'A' }],
      },
    ]);
    const prepared = await service.prepare(owner, repositoryId, {
      question: 'Why authentication?',
    });
    const events = [];
    for await (const event of prepared.stream()) events.push(event);
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      citations: [expect.objectContaining({ kind: 'commit' })],
    });
  });

  describe('regenerate and edit-and-resend', () => {
    function recordingProvider(answers: string[], seen: number[]): AIProvider {
      return {
        name: 'fake',
        model: 'fake-model',
        async *stream(input) {
          seen.push(input.messages.length);
          const answer = answers.shift();
          if (!answer) throw new Error('provider unavailable');
          yield { type: 'delta', text: answer };
          yield { type: 'completed', usage: { inputTokens: 10, outputTokens: 5 } };
        },
      };
    }

    async function ask(service: ChatService, repositoryId: string, body: Record<string, unknown>) {
      const prepared = await service.prepare(owner, repositoryId, body);
      const events = [];
      for await (const event of prepared.stream()) events.push(event);
      const done = events.at(-1);
      if (!done || done.type !== 'done') throw new Error('Missing completion event.');
      return done;
    }

    it('replaces the last answer and sends the model only the earlier context', async () => {
      const seen: number[] = [];
      const provider = recordingProvider(
        ['First [S1].', 'Second [S1].', 'Second again [S1].'],
        seen,
      );
      const { service, repositoryId } = await fixture(provider);
      const first = await ask(service, repositoryId, { question: 'Explain authenticate.' });
      const second = await ask(service, repositoryId, {
        question: 'What does it return?',
        sessionId: first.sessionId,
      });
      const regenerated = await ask(service, repositoryId, {
        question: 'What does it return?',
        sessionId: first.sessionId,
        replaceFromMessageId: second.userMessageId,
      });
      // Prior turn (2 messages) + the current question; the replaced turn is excluded.
      expect(seen).toEqual([1, 3, 3]);
      const saved = await service.getSession(owner, repositoryId, first.sessionId);
      expect(saved.messages.map((message) => message.content)).toEqual([
        'Explain authenticate.',
        'First [S1].',
        'What does it return?',
        'Second again [S1].',
      ]);
      expect(saved.messages[2]?.id).toBe(regenerated.userMessageId);
      expect(saved.messages[3]?.id).toBe(regenerated.assistantMessageId);
    });

    it('edits an earlier question and drops every later turn', async () => {
      const seen: number[] = [];
      const provider = recordingProvider(['One [S1].', 'Two [S1].', 'Edited [S1].'], seen);
      const { service, repositoryId } = await fixture(provider);
      const first = await ask(service, repositoryId, { question: 'Explain authenticate.' });
      await ask(service, repositoryId, { question: 'And then?', sessionId: first.sessionId });
      await ask(service, repositoryId, {
        question: 'Explain authenticate in detail.',
        sessionId: first.sessionId,
        replaceFromMessageId: first.userMessageId,
      });
      expect(seen.at(-1)).toBe(1);
      const saved = await service.getSession(owner, repositoryId, first.sessionId);
      expect(saved.messages.map((message) => message.content)).toEqual([
        'Explain authenticate in detail.',
        'Edited [S1].',
      ]);
    });

    it('counts replaced turns toward the hourly limit', async () => {
      const provider = recordingProvider(['A [S1].', 'B [S1].', 'C [S1].'], []);
      const { service, repositoryId } = await fixture(provider, {
        MAX_CHAT_REQUESTS_PER_HOUR: '2',
      });
      const first = await ask(service, repositoryId, { question: 'Explain authenticate.' });
      await ask(service, repositoryId, {
        question: 'Explain authenticate.',
        sessionId: first.sessionId,
        replaceFromMessageId: first.userMessageId,
      });
      const latest = await service.getSession(owner, repositoryId, first.sessionId);
      await expect(
        service.prepare(owner, repositoryId, {
          question: 'Explain authenticate.',
          sessionId: first.sessionId,
          replaceFromMessageId: latest.messages[0]?.id,
        }),
      ).rejects.toMatchObject({ status: 429 });
    });

    it('rejects replacing an assistant message, an unknown message, or without a session', async () => {
      const provider = recordingProvider(['A [S1].'], []);
      const { service, repositoryId } = await fixture(provider);
      const first = await ask(service, repositoryId, { question: 'Explain authenticate.' });
      await expect(
        service.prepare(owner, repositoryId, {
          question: 'Again?',
          sessionId: first.sessionId,
          replaceFromMessageId: first.assistantMessageId,
        }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.prepare(owner, repositoryId, {
          question: 'Again?',
          sessionId: first.sessionId,
          replaceFromMessageId: '33333333-3333-3333-3333-333333333333',
        }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        service.prepare(owner, repositoryId, {
          question: 'Again?',
          replaceFromMessageId: first.userMessageId,
        }),
      ).rejects.toMatchObject({ status: 422 });
    });

    it('keeps the original turn when a regenerate fails', async () => {
      const provider = recordingProvider(['Original [S1].'], []);
      const { service, repositoryId } = await fixture(provider);
      const first = await ask(service, repositoryId, { question: 'Explain authenticate.' });
      await expect(
        ask(service, repositoryId, {
          question: 'Explain authenticate.',
          sessionId: first.sessionId,
          replaceFromMessageId: first.userMessageId,
        }),
      ).rejects.toThrow('provider unavailable');
      const saved = await service.getSession(owner, repositoryId, first.sessionId);
      expect(saved.messages.map((message) => message.content)).toEqual([
        'Explain authenticate.',
        'Original [S1].',
      ]);
    });
  });
});
