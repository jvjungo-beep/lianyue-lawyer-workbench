import React, { useRef, useState } from 'react';
import { validateBatch } from '../../draftingDrop';
import './fileTarget.css';

type Props = {
  children: React.ReactNode;
  className?: string;
  accept?: string;
  maxMiB?: number;
  title: string;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
};
// A missed drop should not navigate away from the unsaved draft. Leave text dragging intact.
export function guardFileDrop(e: React.DragEvent) {
  if (e.dataTransfer.types.includes('Files')) {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'none';
  }
}
export function FileTarget({
  children,
  title,
  className = '',
  accept = '.doc,.docx,.pdf,.txt,.md',
  maxMiB = 12,
  disabled,
  onFiles,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [over, highlight] = useState(false),
    [notice, warn] = useState('');
  function locked() {
    return disabled || input.current?.matches(':disabled');
  }
  function acceptFiles(files: File[]) {
    if (locked()) return;
    const issue = validateBatch(files, accept, maxMiB);
    warn(issue);
    if (!issue) onFiles(files);
  }
  function hover(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    const allowed = !locked();
    highlight(allowed);
    e.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
  }
  return (
    <label
      className={className + ' draft-target' + (over ? ' draft-over' : '')}
      onDragEnter={hover}
      onDragOver={hover}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) highlight(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        highlight(false);
        if (locked()) return;
        if (Array.from(e.dataTransfer.items).some((i) => i.webkitGetAsEntry?.()?.isDirectory)) {
          warn('本批未导入，请拖入文件。整个目录请用文件夹按钮选择。');
          return;
        }
        acceptFiles(Array.from(e.dataTransfer.files));
      }}
    >
      <span>{children}</span>
      <span>{over ? '松开添加文件' : '点击选择或拖入文件'}</span>
      <input
        ref={input}
        type="file"
        aria-label={title}
        multiple
        hidden
        accept={accept}
        disabled={disabled}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          acceptFiles(files);
        }}
      />
      {notice && <span role="alert">{notice}</span>}
    </label>
  );
}
