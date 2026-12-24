export function validateBatch(files: Pick<File, 'name' | 'size'>[], accept: string, maxMiB = 12) {
  if (!files.length) return '请拖入文件，文件夹请使用选择文件夹功能。';
  const formats = accept.split(',');
  for (const f of files) {
    if (/^[.~]/.test(f.name)) return f.name + ' 是隐藏或临时文件，请重新选择。';
    if (!formats.some((ext) => f.name.toLowerCase().endsWith(ext)))
      return '本批未导入：' + f.name + ' 格式不符。支持 ' + formats.join('、');
    if (f.size > maxMiB * 1024 * 1024) return '本批未导入：' + f.name + ' 超过 ' + maxMiB + ' MiB。';
  }
  return '';
}
