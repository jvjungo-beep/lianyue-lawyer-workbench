/** 模块 4 首页快捷入口与主视图共用的 .docx / 大小校验。 */
export function contractReviewFileError(file: Pick<File, 'name' | 'size'> | null | undefined): string {
  if (!file) return '请选择一份 .docx 合同';
  if (!/\.docx$/i.test(file.name)) {
    return '合同审查当前仅接受 .docx 合同；旧 .doc/.wps 请先在 Word/WPS 中另存为 .docx';
  }
  if (file.size > 30 * 1024 * 1024) return '合同文件超过 30 MiB 上限';
  return '';
}

