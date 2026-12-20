export const CITATION_PATTERN = /\[([SHPI]\d+)\]/g;
export const CITATION_HREF_PREFIX = '#cite-';

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
}

/**
 * Turns evidence markers such as [S1] in prose into link nodes so they render as
 * citation chips. Code and inline code are separate node types and stay untouched.
 */
export function remarkCitations() {
  function visit(node: MdastNode): void {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    node.children = node.children.flatMap((child): MdastNode[] => {
      if (child.type !== 'text' || !child.value) {
        visit(child);
        return [child];
      }
      const parts: MdastNode[] = [];
      let last = 0;
      for (const match of child.value.matchAll(CITATION_PATTERN)) {
        const start = match.index ?? 0;
        if (start > last) parts.push({ type: 'text', value: child.value.slice(last, start) });
        parts.push({
          type: 'link',
          url: `${CITATION_HREF_PREFIX}${match[1]}`,
          children: [{ type: 'text', value: match[1] }],
        });
        last = start + match[0].length;
      }
      if (parts.length === 0) return [child];
      if (last < child.value.length) parts.push({ type: 'text', value: child.value.slice(last) });
      return parts;
    });
  }
  return (tree: MdastNode) => visit(tree);
}
