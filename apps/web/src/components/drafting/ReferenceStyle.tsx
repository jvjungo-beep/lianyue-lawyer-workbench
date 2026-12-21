import { FileTarget } from './FileTarget';
import React, { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { draftingApi } from '../../api';
import { detectStyle } from '../../referenceStyle';
import './reference.css';

export function ReferenceStyle({
  selected,
  onChange,
  disabled = false,
}: {
  selected: string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [options, setOptions] = useState<string[]>(selected),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const active = React.useRef(true);
  React.useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function read(files: File[]) {
    if (!files.length || disabled || busy) return;
    if (files.length > 5) {
      setMessage('每次最多 5 份，当前选项未改变。');
      return;
    }
    setBusy(true);
    onChange([]);
    setOptions([]);
    const found = new Set<string>();
    let count = 0;
    const errors: string[] = [];
    for (const [i, file] of files.entries()) {
      try {
        if (file.size > 12 * 1024 * 1024 || !/\.(docx?|pdf|txt|md)$/i.test(file.name))
          throw Error('格式或大小不支持');
        // Use an anonymous filename even on the local parser.
        const local = new File([file], 'reference.' + file.name.split('.').pop(), { type: file.type });
        const { text } = await draftingApi.upload(local);
        const tags = detectStyle(text);
        if (!tags.length) throw Error('未匹配常用结构，请使用有正文的范本');
        tags.forEach((tag) => found.add(tag));
        count++;
      } catch (e) {
        errors.push('第' + (i + 1) + '份：' + (e instanceof Error ? e.message : '读取失败'));
      }
    }
    if (!active.current) return;
    setOptions([...found]);
    setMessage('已识别 ' + count + ' 份。' + errors.join('；'));
    setBusy(false);
  }
  return (
    <div className="ref-style">
      <FileTarget className="ref-control" title="上传参考模板" disabled={disabled || busy} onFiles={read}>
        <BookOpen size={16} />
        {busy ? '本机分析中…' : '上传参考模板'}
      </FileTarget>
      <small>
        同类成稿 · 最多 5 份 · DOC（Mac）、DOCX、文字 PDF、TXT、MD。仅参考写法，不作为本案证据。重新上传会替换选项。
      </small>
      {message && <small>{message}</small>}
      {options.length > 0 && (
        <>
          <strong>勾选后用于 AI 起草与润色 · {selected.length} 项</strong>
          {options.map((tag) => (
            <label key={tag}>
              <input
                type="checkbox"
                disabled={disabled || busy}
                checked={selected.includes(tag)}
                onChange={() =>
                  onChange(selected.includes(tag) ? selected.filter((x) => x !== tag) : [...selected, tag])
                }
              />{' '}
              {tag}
            </label>
          ))}
          <small>只随本次请求发送选中的风格说明，不发送范本原文或文件名。关闭文稿后不保留。</small>
          {selected.length > 0 && (
            <button type="button" disabled={disabled || busy} onClick={() => onChange([])}>
              停用参考
            </button>
          )}
        </>
      )}
    </div>
  );
}
