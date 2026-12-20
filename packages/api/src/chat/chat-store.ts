import type { ChatCitationDto, ChatMessageDto, ChatSessionDto } from '@archaeologist/shared';

export interface SaveChatTurnInput {
  sessionId: string | null;
  ownerUserId: string;
  repositoryId: string;
  question: string;
  answer: string;
  citations: ChatCitationDto[];
  provider: string;
  model: string;
  tokensIn: number | null;
  tokensOut: number | null;
  /**
   * Regenerate / edit-and-resend: this user message and every later message in the
   * session are superseded by the new turn, atomically with saving it.
   */
  replaceFromMessageId?: string | null;
}

export interface SavedChatTurn {
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
}

export interface ChatStore {
  listSessions(ownerUserId: string, repositoryId: string, limit: number): Promise<ChatSessionDto[]>;
  getSession(id: string): Promise<ChatSessionDto | null>;
  /** Active (not superseded) messages, oldest first. */
  listMessages(sessionId: string, limit: number): Promise<ChatMessageDto[]>;
  /** Counts every user turn, including superseded ones, so replacing cannot bypass limits. */
  countRecentTurns(ownerUserId: string, since: Date): Promise<number>;
  saveTurn(input: SaveChatTurnInput): Promise<SavedChatTurn>;
}
