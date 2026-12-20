'use client';

import 'highlight.js/styles/github-dark.css';

import Link from 'next/link';
import { memo, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';

import type { ChatCitationDto } from '@archaeologist/shared';

import { CopyButton } from '@/components/chat/copy-button';
import { CITATION_HREF_PREFIX, remarkCitations } from '@/components/chat/remark-citations';
import { cn } from '@/lib/utils';

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
}

function hastText(node: HastNode | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value ?? '';
  return (node.children ?? []).map(hastText).join('');
}

function codeLanguage(node: HastNode | undefined): string | null {
  const code = node?.children?.find((child) => child.tagName === 'code');
  const classes = code?.properties?.className;
  const list = Array.isArray(classes) ? classes : [];
  const language = list.find((name) => typeof name === 'string' && name.startsWith('language-'));
  return typeof language === 'string' ? language.slice('language-'.length) : null;
}

export function citationLabel(citation: ChatCitationDto): string {
  if (citation.kind && citation.kind !== 'source') {
    return citation.kind.replace('_', ' ');
  }
  return `${citation.filePath}:${citation.startLine}`;
}

export function citationHref(citation: ChatCitationDto, repositoryId: string): string {
  if (citation.kind && citation.kind !== 'source') return citation.githubUrl;
  const path = citation.filePath.split('/').map(encodeURIComponent).join('/');
  return `/repositories/${repositoryId}/files/${path}#L${citation.startLine}`;
}

const chipClass =
  'mx-0.5 inline-flex items-center rounded-full bg-secondary px-1.5 py-px align-[0.1em] text-[0.7rem] font-medium leading-4 text-muted-foreground no-underline transition-colors hover:bg-primary hover:text-primary-foreground';

function CitationChip({
  citation,
  repositoryId,
  children,
}: {
  citation: ChatCitationDto;
  repositoryId: string;
  children: ReactNode;
}) {
  const href = citationHref(citation, repositoryId);
  const title = citationLabel(citation);
  if (citation.kind && citation.kind !== 'source') {
    return (
      <a href={href} target="_blank" rel="noreferrer" title={title} className={chipClass}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} title={title} className={chipClass}>
      {children}
    </Link>
  );
}

function CodeBlock({
  node,
  children,
  ...props
}: ComponentPropsWithoutRef<'pre'> & { node?: HastNode }) {
  const language = codeLanguage(node);
  return (
    <div className="not-prose my-4 overflow-hidden rounded-xl border border-border bg-[#0d1117]">
      <div className="flex items-center justify-between border-b border-border/60 bg-secondary/60 px-4 py-1.5 text-xs text-muted-foreground">
        <span className="font-mono">{language ?? 'text'}</span>
        <CopyButton text={hastText(node)} label="Copy code" showLabel />
      </div>
      <pre {...props} className="overflow-x-auto p-4 text-[13px] leading-relaxed">
        {children}
      </pre>
    </div>
  );
}

export const MarkdownMessage = memo(function MarkdownMessage({
  content,
  citations,
  repositoryId,
  streaming = false,
}: {
  content: string;
  citations: ChatCitationDto[];
  repositoryId: string;
  streaming?: boolean;
}) {
  const byId = new Map(citations.map((citation) => [citation.id, citation]));

  const components: Components = {
    pre: CodeBlock as Components['pre'],
    a({ href, children, node: _node, ...props }) {
      if (href?.startsWith(CITATION_HREF_PREFIX)) {
        const citation = byId.get(href.slice(CITATION_HREF_PREFIX.length));
        if (!citation) {
          // Markers stream in before the server validates them; show them muted until then.
          return <span className={cn(chipClass, 'hover:bg-secondary')}>{children}</span>;
        }
        return (
          <CitationChip citation={citation} repositoryId={repositoryId}>
            {children}
          </CitationChip>
        );
      }
      return (
        <a {...props} href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
    table({ node: _node, ...props }) {
      return (
        <div className="my-4 overflow-x-auto">
          <table {...props} className="my-0" />
        </div>
      );
    },
  };

  return (
    <div
      className={cn(
        'prose prose-invert max-w-none break-words text-[15px] leading-7',
        'prose-headings:font-semibold prose-headings:tracking-tight prose-h1:text-xl prose-h2:text-lg prose-h3:text-base',
        'prose-p:my-3 prose-ul:my-3 prose-ol:my-3 prose-li:my-1 prose-li:marker:text-muted-foreground',
        'prose-a:text-primary prose-a:underline-offset-2 prose-strong:text-foreground',
        'prose-code:rounded-md prose-code:bg-secondary prose-code:px-1.5 prose-code:py-0.5 prose-code:text-[0.85em] prose-code:font-normal prose-code:before:content-none prose-code:after:content-none',
        'prose-th:border prose-th:border-border prose-th:px-3 prose-th:py-2 prose-td:border prose-td:border-border prose-td:px-3 prose-td:py-2',
        '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
        streaming && 'chat-streaming',
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCitations]}
        rehypePlugins={[[rehypeHighlight, { detect: false }]]}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
