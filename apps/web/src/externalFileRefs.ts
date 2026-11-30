/**
 * A file dropped into the chat/composer is only a *reference* to the lawyer's
 * local file. It must never be uploaded, copied into the case folder, parsed or
 * indexed until the lawyer explicitly asks for it. Browsers normally hide the
 * absolute path, so we recover it from the drag payload when possible and keep
 * the bare file name as a fallback.
 */
export interface ExternalFileRef {
  id: string;
  name: string;
  /** Absolute local path when the browser exposed it; undefined otherwise. */
  path?: string;
}

function safeGetData(transfer: DataTransfer | null, type: string): string {
  if (!transfer) return '';
  try {
    return transfer.getData(type) || '';
  } catch {
    return '';
  }
}

function basename(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

function pathFromFileUri(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('#')) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'file:') return undefined;
    return decodeURIComponent(url.pathname) || undefined;
  } catch {
    return undefined;
  }
}

/** Best-effort extraction of absolute paths from a macOS/Chromium drag payload. */
export function collectDroppedPaths(transfer: DataTransfer | null): string[] {
  const uriPaths: string[] = [];
  for (const line of safeGetData(transfer, 'text/uri-list').split(/\r?\n/)) {
    const resolved = pathFromFileUri(line);
    if (resolved) uriPaths.push(resolved);
  }
  if (uriPaths.length > 0) return uriPaths;

  const plainPaths: string[] = [];
  for (const line of safeGetData(transfer, 'text/plain').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) plainPaths.push(trimmed);
  }
  return plainPaths;
}

export function resolveDroppedFileRefs(files: File[], transfer: DataTransfer | null): ExternalFileRef[] {
  const paths = collectDroppedPaths(transfer);
  const byName = new Map<string, string>();
  for (const p of paths) {
    const key = basename(p);
    if (key && !byName.has(key)) byName.set(key, p);
  }

  return Array.from(files).map((file, index) => {
    const nativePath = (file as File & { path?: string }).path;
    const path = nativePath || byName.get(file.name) || paths[index];
    return {
      id: `ext-${Date.now().toString(36)}-${index}`,
      name: file.name,
      ...(path ? { path } : {})
    };
  });
}

export function sameExternalRef(a: ExternalFileRef, b: ExternalFileRef): boolean {
  return a.path ? a.path === b.path : a.name === b.name && !b.path;
}

/** Human-readable reference line appended to the model context (never executed). */
export function formatExternalRefs(refs: ExternalFileRef[]): string[] {
  return refs.map((ref) =>
    ref.path ? `${ref.name} — ${ref.path}` : `${ref.name} — 浏览器未提供本地路径`
  );
}
