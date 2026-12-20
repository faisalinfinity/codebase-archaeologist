import type { ChatMessageDto, ChatSessionDto } from '@archaeologist/shared';

import { NotFoundError, ValidationError } from '../errors';
import type { ChatStore, SaveChatTurnInput, SavedChatTurn } from './chat-store';

export class InMemoryChatStore implements ChatStore {
  readonly sessions = new Map<string, ChatSessionDto>();
  readonly messages = new Map<string, ChatMessageDto[]>();
  /** Replaced by regenerate / edit; hidden from listings but still rate-limited. */
  readonly supersededMessages = new Map<string, ChatMessageDto[]>();

  async listSessions(
    ownerUserId: string,
    repositoryId: string,
    limit: number,
  ): Promise<ChatSessionDto[]> {
    return [...this.sessions.values()]
      .filter(
        (session) => session.ownerUserId === ownerUserId && session.repositoryId === repositoryId,
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }

  async getSession(id: string): Promise<ChatSessionDto | null> {
    return this.sessions.get(id) ?? null;
  }

  async listMessages(sessionId: string, limit: number): Promise<ChatMessageDto[]> {
    return (this.messages.get(sessionId) ?? []).slice(-limit);
  }

  async countRecentTurns(ownerUserId: string, since: Date): Promise<number> {
    let count = 0;
    for (const sessionId of this.sessions.keys()) {
      if (this.sessions.get(sessionId)?.ownerUserId !== ownerUserId) continue;
      const messages = [
        ...(this.messages.get(sessionId) ?? []),
        ...(this.supersededMessages.get(sessionId) ?? []),
      ];
      count += messages.filter(
        (message) => message.role === 'user' && new Date(message.createdAt) >= since,
      ).length;
    }
    return count;
  }

  async saveTurn(input: SaveChatTurnInput): Promise<SavedChatTurn> {
    if (input.replaceFromMessageId && !input.sessionId) {
      throw new ValidationError('A session is required to replace a message.');
    }
    const now = new Date();
    let session = input.sessionId ? this.sessions.get(input.sessionId) : null;
    if (
      input.sessionId &&
      (!session ||
        session.ownerUserId !== input.ownerUserId ||
        session.repositoryId !== input.repositoryId)
    ) {
      throw new NotFoundError('Chat session not found.');
    }
    if (!session) {
      session = {
        id: crypto.randomUUID(),
        ownerUserId: input.ownerUserId,
        repositoryId: input.repositoryId,
        title: input.question.slice(0, 80),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    }
    const userMessage: ChatMessageDto = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      role: 'user',
      content: input.question,
      citations: [],
      provider: null,
      model: null,
      tokenUsage: null,
      createdAt: now.toISOString(),
    };
    const assistantMessage: ChatMessageDto = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      role: 'assistant',
      content: input.answer,
      citations: input.citations,
      provider: input.provider,
      model: input.model,
      tokenUsage:
        input.tokensIn !== null && input.tokensOut !== null
          ? input.tokensIn + input.tokensOut
          : null,
      createdAt: new Date(now.getTime() + 1).toISOString(),
    };
    let active = this.messages.get(session.id) ?? [];
    if (input.replaceFromMessageId) {
      const index = active.findIndex(
        (message) => message.id === input.replaceFromMessageId && message.role === 'user',
      );
      if (index < 0) throw new NotFoundError('Chat message not found.');
      this.supersededMessages.set(session.id, [
        ...(this.supersededMessages.get(session.id) ?? []),
        ...active.slice(index),
      ]);
      active = active.slice(0, index);
    }
    this.sessions.set(session.id, { ...session, updatedAt: assistantMessage.createdAt });
    this.messages.set(session.id, [...active, userMessage, assistantMessage]);
    return {
      sessionId: session.id,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
    };
  }
}
