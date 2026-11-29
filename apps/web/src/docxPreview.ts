const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TAG_RE = /<[^>]+>/g;

type XmlToken = {
  kind: 'element' | 'text' | 'close';
  name?: string;
  rawOpen?: string;
  rawClose?: string;
  value?: string;
  children?: XmlToken[];
};

export async function readBlobPrefix(blob: Blob, length: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(0, length).arrayBuffer());
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

export async function validateDocxPreviewBlob(blob: Blob): Promise<void> {
  if (blob.size <= 0) throw new Error('empty-docx-blob');
  const prefix = await readBlobPrefix(blob, 4);
  const hasZipMagic = prefix[0] === 80 && prefix[1] === 75 && prefix[2] === 3 && prefix[3] === 4;
  if (!hasZipMagic) throw new Error(`invalid-docx-zip-magic:${bytesToHex(prefix) || 'empty'}`);
}

export function isInvalidDocxBlobError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return message === 'empty-docx-blob' || message.startsWith('invalid-docx-zip-magic:');
}

function tokenize(xml: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  let cursor = 0;
  TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_RE.exec(xml)) !== null) {
    if (match.index > cursor) tokens.push({ kind: 'text', value: xml.slice(cursor, match.index) });
    cursor = match.index + match[0].length;
    const raw = match[0];
    if (raw.startsWith('</')) {
      tokens.push({ kind: 'close', value: raw });
    } else if (/^<[a-zA-Z]/.test(raw)) {
      const name = /^<([^\s/>]+)/.exec(raw)?.[1] ?? '';
      tokens.push({ kind: 'element', name, rawOpen: raw, rawClose: '', children: [] });
    } else {
      tokens.push({ kind: 'text', value: raw });
    }
  }
  if (cursor < xml.length) tokens.push({ kind: 'text', value: xml.slice(cursor) });
  return tokens;
}

function parseTree(tokens: XmlToken[]): XmlToken[] {
  const roots: XmlToken[] = [];
  const stack: XmlToken[] = [];
  for (const token of tokens) {
    if (token.kind === 'close') {
      const node = stack.pop();
      if (node) node.rawClose = token.value;
      continue;
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.children!.push(token);
    else roots.push(token);
    if (token.kind === 'element' && !token.rawOpen!.endsWith('/>')) stack.push(token);
  }
  return roots;
}

function serializeNodes(nodes: XmlToken[]): string {
  return nodes.map((node) => node.kind === 'element'
    ? node.rawOpen! + serializeNodes(node.children!) + (node.rawClose || '')
    : node.value || '').join('');
}

function isElement(token: XmlToken, name?: string): boolean {
  return token.kind === 'element' && (!name || token.name === name);
}

function cloneNode(node: XmlToken): XmlToken {
  return { ...node, children: (node.children || []).map((child) => child.kind === 'element' ? cloneNode(child) : child) };
}

function cloneRunPrFrom(node: XmlToken): XmlToken | null {
  const runPr = (node.children || []).find((child) => isElement(child, 'w:rPr'));
  return runPr ? cloneNode(runPr) : null;
}

function hoistNestedRun(run: XmlToken): XmlToken[] {
  const outerRunPr = cloneRunPrFrom(run);
  const replacement: XmlToken[] = [];
  let residue: XmlToken | null = null;
  const appendResidue = (token: XmlToken) => {
    if (!residue) {
      residue = { kind: 'element', name: 'w:r', rawOpen: '<w:r>', rawClose: '</w:r>', children: [] };
      if (outerRunPr) residue.children!.push(cloneNode(outerRunPr));
    }
    residue.children!.push(token);
  };
  for (const child of run.children || []) {
    if (isElement(child, 'w:rPr')) continue;
    if (isElement(child, 'w:r')) {
      if (residue) {
        replacement.push(residue);
        residue = null;
      }
      if (outerRunPr && !(child.children || []).some((grandchild) => isElement(grandchild, 'w:rPr'))) {
        child.children!.unshift(cloneNode(outerRunPr));
      }
      replacement.push(child);
    } else {
      appendResidue(child);
    }
  }
  if (residue) replacement.push(residue);
  return replacement;
}

function hoistAllNestedRuns(nodes: XmlToken[]): boolean {
  let changed = false;
  for (let index = 0; index < nodes.length; index += 1) {
    const token = nodes[index];
    if (!isElement(token)) continue;
    if (token.name === 'w:r' && (token.children || []).some((child) => isElement(child, 'w:r'))) {
      nodes.splice(index, 1, ...hoistNestedRun(token));
      changed = true;
      index -= 1;
      continue;
    }
    if (hoistAllNestedRuns(token.children || [])) changed = true;
  }
  return changed;
}

export function flattenNestedDocxRuns(xml: string): string {
  const roots = parseTree(tokenize(xml));
  hoistAllNestedRuns(roots);
  return serializeNodes(roots);
}

export function hasNestedDocxRuns(xml: string): boolean {
  return /<w:r(?:\s[^>]*)?>(?:(?!<\/w:r>).)*?<w:r(?:\s[^>]*)?>/s.test(xml);
}

export async function normalizeDocxNestedPageBreakRuns(blob: Blob): Promise<Blob> {
  try {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const documentFile = zip.file('word/document.xml');
    if (!documentFile) return blob;
    const xml = await documentFile.async('string');
    if (!hasNestedDocxRuns(xml)) return blob;
    const normalized = flattenNestedDocxRuns(xml);
    if (normalized === xml) return blob;
    zip.file('word/document.xml', normalized);
    return await zip.generateAsync({ type: 'blob', mimeType: DOCX_MIME });
  } catch {
    return blob;
  }
}
