import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import mammoth from 'mammoth';
import { parseTemplate, renderTemplate, installTemplate, library, loadTemplate } from '../modules/drafting/templates.js';
import { decodeXmlEntities, scanXmlElementTags } from '../modules/drafting/xmlText.js';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const key = 'word/document.xml';
const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const doc = (content: string, parts: Record<string, string> = {}) =>
  Buffer.from(
    zipSync({
      [key]: strToU8(
        `<w:document xmlns:w="${wordNamespace}" xmlns:x="${wordNamespace}"><w:body><w:p><w:r><w:t>` +
          content +
          '</w:t></w:r></w:p></w:body></w:document>',
      ),
      ...Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])),
    }),
  );
const status400 = (error: unknown) => {
  assert.equal((error as { statusCode?: number })?.statusCode, 400);
  return true;
};
const sample = doc('申请人：【姓</w:t></w:r><w:r><w:t>名】，被申请人：【姓名】，日期：【　】年');
test('recognize split Word runs, repeated names and unnamed dates independently', () => {
  const lines = parseTemplate(sample);
  assert.equal(lines[0], '申请人：【姓名】，被申请人：【姓名】，日期：【　】年');
  const out = renderTemplate(sample, ['甲 & 乙', '丙', '2026']);
  const xml = strFromU8(unzipSync(out)[key]);
  assert.match(xml, /内部草稿/);
  assert.match(xml, /甲 &amp; 乙/);
  assert.match(xml, /丙/);
  assert.doesNotMatch(xml, /【/);
  assert.throws(() => renderTemplate(sample, []));
});

test('显示保留正文制表与换行，不把制表位设置当作正文，跨片段写回仍按文字定位', () => {
  const stops = '<w:pPr><w:tabs><w:tab w:val="left" w:pos="320"/></w:tabs></w:pPr>';
  const start = '题头</w:t></w:r></w:p><w:p>' + stops + '<w:r><w:t>';
  for (const [separator, visible] of [
    ['<w:tab/>', '\t'], ['<w:ptab w:alignment="left" />', '\t'],
    ['<w:br/>', '\n'], ['<w:br w:type="page"/>', '\n'], ['<w:cr></w:cr>', '\n'],
  ]) {
    const input = doc(start + '1</w:t>' + separator + '<w:t>【金</w:t></w:r><w:r><w:t>额】元，2</w:t>' +
      separator + '<w:t>【金额】元，尾注&amp;【备注】。');
    const line = '1' + visible + '【金额】元，2' + visible + '【金额】元，尾注&【备注】。';
    assert.deepEqual(parseTemplate(input), ['题头', line]);
    const body = strFromU8(unzipSync(renderTemplate(input, ['100.00', '55.00', '']))[key]);
    scanXmlElementTags(body);
    assert(body.includes(stops));
    assert(body.includes('1</w:t>' + separator + '<w:t>100.00</w:t></w:r><w:r><w:t>元，2</w:t>' +
      separator + '<w:t>55.00元，尾注&amp;【备注】。'));
  }
});

test('占位符跨片段且内部含分隔时，审校顺序与写回后的位置一致', () => {
  const input = doc('序号【序</w:t><w:tab/><w:br/><w:t>号】【金额】元。');
  assert.deepEqual(parseTemplate(input), ['序号【序号】\t\n【金额】元。']);
  const body = strFromU8(unzipSync(renderTemplate(input, ['1', '100.00']))[key]);
  assert(body.includes('序号1</w:t><w:tab/><w:br/><w:t>100.00元。'));
});

test('M7-24 旧模板软分隔保留原件坐标，整段身份恢复完整角色，混合段仍须逐栏', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-old-role-'));
  const para = '</w:t></w:r></w:p><w:p><w:r><w:t>';
  const literal = installTemplate(root, '不同换行.docx', '示例',
    doc('被\n申请人：【姓名】' + para + '被</w:t><w:br/><w:t>申请人：【姓名】'));
  assert.deepEqual(loadTemplate(root, literal.id).fieldOnlyRows, [0]);
  for (const role of ['申请人', '上诉人']) {
    for (const control of ['br', 'cr', 'tab', 'ptab']) {
      const sep = '</w:t><w:' + control + '/><w:t>';
      const display = control.endsWith('tab') ? '\t' : '\n';
      const head = '被' + sep + role + sep + '：';
      const data = doc(head + '【姓名】，住所地：【住所地】。' + para + head +
        '【姓</w:t></w:r><w:r><w:t>名】，1' + sep + '【金额】元。' + para + '被' + para + role + '：【姓名】');
      const { id } = installTemplate(root, '样本.docx', '示例', data);
      const file = join(root, '.letter-drafts', 'templates', id + '.json');
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      const old = JSON.stringify({ ...saved, lines: saved.lines.map((s: string) => s.replace(/\s/g, '')) });
      writeFileSync(file, old);
      const shown = '被' + display + role + display + '：';
      assert.deepEqual(loadTemplate(root, id).lines, [
        shown + '【姓名】，住所地：【住所地】。', shown + '【姓名】，1' + display + '【金额】元。', '被', role + '：【姓名】',
      ]);
      const values = ['', '', '乙', '120', '甲'];
      const xml = strFromU8(unzipSync(renderTemplate(data, values, { 0: ['乙，住所地：乙街'] }))[key]);
      assert(xml.includes('被' + role + '：乙，住所地：乙街'));
      assert(xml.includes(head + '乙</w:t></w:r><w:r><w:t>，1' + sep + '120元。' + para + '被' + para + role + '：甲'));
      assert.throws(() => renderTemplate(data, values, { 1: ['不可整段覆盖'] }), status400);
      assert.equal(readFileSync(file, 'utf8'), old);
    }
  }
});

test('旧模板按已校验的原件恢复显示行，不覆盖缓存，不改文书类型与数量', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-old-breaks-'));
  const data = doc('1</w:t><w:tab/><w:t>【金额】元</w:t><w:cr/><w:t>2、【金额】元');
  const { id } = installTemplate(root, '旧表.docx', '示例', data, 'other');
  const file = join(root, '.letter-drafts', 'templates', id + '.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const expected = ['1\t【金额】元\n2、【金额】元'];
  assert.deepEqual(saved.lines, expected);
  saved.lines = ['1【金额】元2、【金额】元'];
  const old = JSON.stringify(saved);
  writeFileSync(file, old);
  assert.deepEqual(loadTemplate(root, id).lines, expected);
  assert.equal(library(root)[0].count, 2);
  assert.equal(installTemplate(root, '副本.docx', '示例', data, 'preserve').docType, 'other');
  assert.equal(readFileSync(file, 'utf8'), old);
});

test('local library deduplicates by file, rejects invalid templates and paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-library-'));
  for (let n = 0; n < 2; n++) installTemplate(root, '示例.docx', '示例', sample);
  assert.equal(library(root).length, 1);
  assert.throws(() => installTemplate(root, '../模板.docx', '测试', sample));
  assert.throws(() => parseTemplate(doc('已填好的正文')));
});
test('replace natural-person row with multiple verified parties, escape XML and retain draft watermark', () => {
  const out = renderTemplate(doc('申请人：【姓名】'), [''], {
    '0': ['甲 & 乙有限公司，住所地：示例路', '示例自然人'],
  });
  const xml = strFromU8(unzipSync(out)[key]);
  assert.match(xml, /申请人：甲 &amp; 乙有限公司/);
  assert.match(xml, /申请人：示例自然人/);
  assert.match(xml, /内部草稿/);
  assert.throws(() => renderTemplate(doc('事实：【内容】'), [''], { '0': ['不准替换'] }));
});

test('表尾或行尾的自闭合空段不占用栏位索引，逐栏和整段填写均保留原表格', () => {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const party = '原告：【姓名】，住所地：【住所地】。';
  for (const inTable of [false, true]) {
    const withParty = (text: string) => {
      const first = '<w:tr><w:tc>' + paragraph('首格') + '</w:tc><w:tc><w:p w:rsidR="12345678"/></w:tc></w:tr>';
      const second = '<w:tr><w:tc>' + paragraph(text) + '</w:tc><w:tc>' + paragraph('末格') + '</w:tc></w:tr>';
      return '<w:tbl>' + first + (inTable ? second : '') + '</w:tbl>' + (inTable ? '' : paragraph(text));
    };
    const xml = `<w:document xmlns:w="${wordNamespace}"><w:body>${withParty(party)}${paragraph('金额：【金额】元')}</w:body></w:document>`;
    const input = Buffer.from(zipSync({ [key]: strToU8(xml) }));
    assert.deepEqual(parseTemplate(input), ['首格', party, ...(inTable ? ['末格'] : []), '金额：【金额】元']);
    for (const whole of [false, true]) {
      const output = renderTemplate(input, ['甲', '虚拟街', '888'], whole ? { 1: ['乙，住所地：虚拟巷'] } : {});
      const body = strFromU8(unzipSync(output)[key]);
      scanXmlElementTags(body);
      assert.ok(body.includes(withParty(whole ? '原告：乙，住所地：虚拟巷' : '原告：甲，住所地：虚拟街。')));
      assert.ok(body.includes(paragraph('金额：888元')));
    }
  }
});

test('decodes named, decimal and hexadecimal entities once across Word runs', async () => {
  const input = doc(
    '申请人：【&#22995;</w:t></w:r><w:r><w:t>&#x540D;】，日期：【&#12288;】，实体：&lt;&gt;&quot;&apos;&amp;#60;&#65;&#x1F600;',
  );
  assert.deepEqual(parseTemplate(input), ['申请人：【姓名】，日期：【　】，实体：<>"\'&#60;A😀']);
  const out = renderTemplate(input, ['甲 & 乙', '二〇二六']);
  const xml = strFromU8(unzipSync(out)[key]);
  assert.match(xml, /甲 &amp; 乙/);
  assert.match(xml, /二〇二六/);
  assert.match(xml, /&lt;&gt;"'&amp;#60;A😀/);
  const text = (await mammoth.extractRawText({ buffer: out })).value;
  assert.match(text, /甲 & 乙/);
  assert.match(text, /实体：<>"'&#60;A😀/);
});

test('rejects invalid numeric XML code points with an explicit client error', () => {
  for (const entity of ['&#0;', '&#11;', '&#xD800;', '&#xDFFF;', '&#xFFFE;', '&#xFFFF;', '&#x110000;'])
    assert.throws(() => parseTemplate(doc(`正文${entity}【　】`)), status400, entity);
});

test('checks every Word story part for hidden text, revisions, text boxes, altChunk, DOCTYPE and active fields', () => {
  const stories = [
    'word/document.xml',
    'word/header1.xml',
    'word/footer2.xml',
    'word/footnotes.xml',
    'word/endnotes.xml',
    'word/comments.xml',
    'word/glossary/document.xml',
  ];
  const dangerous = [
    '<w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏</w:t></w:r>',
    '<w:r><w:rPr><w:webHidden/></w:rPr><w:t>隐藏</w:t></w:r>',
    '<w:ins><w:r><w:t>插入修订</w:t></w:r></w:ins>',
    '<w:del><w:r><w:delText>删除修订</w:delText></w:r></w:del>',
    '<w:moveFrom><w:r><w:t>移动修订</w:t></w:r></w:moveFrom>',
    '<w:pPrChange><w:pPr/></w:pPrChange>',
    '<w:txbxContent><w:p><w:r><w:t>文本框</w:t></w:r></w:p></w:txbxContent>',
    '<w:altChunk r:id="rId1"/>',
    '<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
    '<w:fldSimple w:instr=" DDEAUTO excel \\! /c "><w:r><w:t>域</w:t></w:r></w:fldSimple>',
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
    '<w:r><w:instrText> DDE</w:instrText></w:r><w:r><w:instrText>AUTO excel \\! /c </w:instrText></w:r>',
  ];
  for (const story of stories) {
    for (const fragment of dangerous) {
      const input =
        story === key
          ? doc(`正文【　】</w:t></w:r>${fragment}<w:r><w:t>`)
          : doc('正文【　】', { [story]: `<w:hdr xmlns:w="${wordNamespace}">${fragment}</w:hdr>` });
      assert.throws(() => parseTemplate(input), status400, `${story}: ${fragment}`);
    }
  }
});

test('rejects visible text in non-body story parts instead of silently discarding it', () => {
  for (const story of ['word/header1.xml', 'word/footer1.xml', 'word/footnotes.xml', 'word/endnotes.xml', 'word/comments.xml', 'word/glossary/document.xml'])
    assert.throws(
      () => parseTemplate(doc('正文【　】', { [story]: `<w:hdr xmlns:w="${wordNamespace}"><w:p><w:r><w:t>可见附注</w:t></w:r></w:p></w:hdr>` })),
      status400,
      story,
    );
});

test('rejects invalid XML 1.0 characters in template text, values and parties but accepts tabs, newlines and supplementary planes', async () => {
  for (const invalid of ['\u0000', '\u000b', '\u001f', '\ufffe', '\uffff']) {
    assert.throws(() => parseTemplate(doc(`正文${invalid}【　】`)), status400, 'template');
    assert.throws(() => renderTemplate(doc('正文【　】'), [invalid]), status400, 'value');
    assert.throws(() => renderTemplate(doc('申请人：【姓名】'), [''], { '0': [invalid] }), status400, 'party');
  }
  for (const invalid of ['\ud800', '\udfff']) {
    assert.throws(() => decodeXmlEntities(`正文${invalid}`), status400, 'decoded template');
    assert.throws(() => renderTemplate(doc('正文【　】'), [invalid]), status400, 'value');
    assert.throws(() => renderTemplate(doc('申请人：【姓名】'), [''], { '0': [invalid] }), status400, 'party');
  }
  const valid = '甲\t乙\n丙\r丁😀';
  assert.deepEqual(parseTemplate(doc(`${valid}【　】`)), [`${valid}【　】`]);
  const out = renderTemplate(doc('正文【　】'), [valid]);
  const xml = strFromU8(unzipSync(out)[key]);
  assert.equal(xml.match(/<w:br\/>/g)?.length, 2);
  assert.match((await mammoth.extractRawText({ buffer: out })).value, /甲\t乙丙丁😀/);
});

test('模板持久化确认后的 docType，显示名变化不改变类型', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-doctype-'));
  const installed = installTemplate(root, '申请书（申请诉讼财产保全用） - 副本 (1).docx', '示例', sample);
  assert.equal(installed.docType, 'preserve');
  assert.equal(library(root)[0].docType, 'preserve');
  const file = join(root, '.letter-drafts', 'templates', installed.id + '.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.docType, 'preserve');
  saved.name = '律师自定义显示名';
  writeFileSync(file, JSON.stringify(saved));
  assert.equal(library(root)[0].docType, 'preserve');
});

test('模板显式 docType 优先于文件名，非法值与不完整旧 JSON 均安全处理', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-doctype-confirm-'));
  const confirmed = installTemplate(root, '申请书（申请诉讼财产保全用）.docx', '示例', sample, 'other');
  assert.equal(confirmed.docType, 'other');
  assert.equal(library(root)[0].docType, 'other');
  const duplicate = installTemplate(root, '申请书（申请撤回起诉用）.docx', '示例', sample, 'withdraw');
  assert.equal(duplicate.added, false);
  assert.equal(duplicate.docType, 'other', '重传不得用新确认值改变首次持久化类型');
  assert.throws(() => installTemplate(root, '其他.docx', '示例', doc('其他【　】'), 'Preserve' as 'other'), status400);

  const file = join(root, '.letter-drafts', 'templates', confirmed.id + '.json');
  const legacy = JSON.parse(readFileSync(file, 'utf8'));
  legacy.name = '申请书（申请撤回起诉用）';
  delete legacy.docType;
  writeFileSync(file, JSON.stringify(legacy));
  const before = readFileSync(file, 'utf8');
  assert.equal(loadTemplate(root, confirmed.id).docType, 'withdraw');
  assert.equal(library(root)[0].docType, 'withdraw');
  assert.equal(readFileSync(file, 'utf8'), before, '旧 JSON 只读兼容不得自动补写');
});

test('危险元素按 local-name 拒绝命名空间别名与任意 Change 修订', () => {
  for (const fragment of [
    '<x:fldSimple x:instr=" DDEAUTO excel "><x:r><x:t>域</x:t></x:r></x:fldSimple>',
    '<x:r><x:rPr><x:vanish/></x:rPr><x:t>隐藏</x:t></x:r>',
    '<x:ins><x:r><x:t>修订</x:t></x:r></x:ins>',
    '<w:tblGridChange/>',
    '<x:tblPrExChange/>',
  ]) {
    const input = doc(`正文【　】</w:t></w:r>${fragment}<w:r><w:t>`);
    assert.throws(() => parseTemplate(input), status400, fragment);
  }
});

test('styles.xml 的隐藏样式及正文 rStyle 不得绕过隐藏文字拒绝', () => {
  const input = doc('正文【　】</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Hidden"/></w:rPr><w:t>旧案秘密', {
    'word/styles.xml': `<w:styles xmlns:w="${wordNamespace}"><w:style w:type="character" w:styleId="Hidden"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`,
  });
  assert.throws(() => renderTemplate(input, ['保留']), status400);
});

test('非正文故事部件的连字符、软连字符和符号均按可见内容拒绝', () => {
  for (const fragment of ['<w:noBreakHyphen/>', '<x:softHyphen/>', '<w:sym w:font="Wingdings" w:char="F0FC"/>']) {
    for (const story of ['word/header1.xml', 'word/footer1.xml', 'word/footnotes.xml', 'word/endnotes.xml', 'word/comments.xml', 'word/glossary/document.xml'])
      assert.throws(
        () =>
          parseTemplate(
            doc('正文【　】', {
              [story]: `<w:hdr xmlns:w="${wordNamespace}" xmlns:x="${wordNamespace}"><w:p><w:r>${fragment}</w:r></w:p></w:hdr>`,
            }),
          ),
        status400,
        `${story}: ${fragment}`,
      );
  }
});

test('正文 w:t 槽位旁的 x:t 旧案文字不得原样透传导出', () => {
  const input = doc('正文【　】</w:t></w:r><x:r><x:t>旧案秘密</x:t></x:r><w:r><w:t>');
  assert.throws(() => renderTemplate(input, ['保留']), status400);
});

test('installTemplate 在真实原子发布竞争点回读同哈希文件并幂等返回', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-install-race-'));
  const realLinkSync = fs.linkSync;
  t.mock.method(fs, 'linkSync', (source: fs.PathLike, destination: fs.PathLike) => {
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    realLinkSync(source, destination);
  });
  const result = installTemplate(root, '竞争模板.docx', '示例', sample);
  assert.equal(result.added, false);
  assert.equal(result.docType, 'other');
  assert.equal(loadTemplate(root, result.id).contents, sample.toString('base64'));
  assert.equal(library(root).length, 1);
});

test('installTemplate 不将损坏的竞争文件当作幂等成功', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-install-corrupt-race-'));
  const realLinkSync = fs.linkSync;
  t.mock.method(fs, 'linkSync', (source: fs.PathLike, destination: fs.PathLike) => {
    const competing = JSON.parse(fs.readFileSync(source, 'utf8'));
    competing.contents = Buffer.from('different-template').toString('base64');
    fs.writeFileSync(destination, JSON.stringify(competing), { flag: 'wx' });
    realLinkSync(source, destination);
  });
  assert.throws(() => installTemplate(root, '竞争模板.docx', '示例', sample), /模板已变动/);
});

test('installTemplate 不吞掉目标已存在之外的发布错误', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ly7-install-io-error-'));
  t.mock.method(fs, 'linkSync', () => {
    throw Object.assign(new Error('模拟磁盘故障'), { code: 'EIO' });
  });
  assert.throws(
    () => installTemplate(root, '故障模板.docx', '示例', sample),
    (error) => (error as NodeJS.ErrnoException).code === 'EIO',
  );
});

test('完整标签扫描拒绝 Unicode 与大写命名空间前缀', () => {
  const unicodePrefix = doc(
    `正文【　】</w:t></w:r><é:fldSimple xmlns:é="${wordNamespace}"><é:r><é:t>域</é:t></é:r></é:fldSimple><w:r><w:t>`,
  );
  assert.throws(() => parseTemplate(unicodePrefix), status400);
  const upperBody = doc(
    `正文【　】</w:t></w:r><W:r xmlns:W="${wordNamespace}"><W:t>旧案秘密</W:t></W:r><w:r><w:t>`,
  );
  assert.throws(() => renderTemplate(upperBody, ['保留']), status400);
  const upperHeader = doc('正文【　】', {
    'word/header1.xml': `<w:hdr xmlns:w="${wordNamespace}" xmlns:W="${wordNamespace}"><w:p><W:r><W:t>页眉旧案</W:t></W:r></w:p></w:hdr>`,
  });
  assert.throws(() => parseTemplate(upperHeader), status400);
});

test('完整标签扫描拒绝正文与页眉 w:t 内的 CDATA 及 XML 注释', () => {
  const bodyCdata = doc('正文【　】</w:t></w:r><w:r><w:t><![CDATA[旧案秘密]]></w:t></w:r><w:r><w:t>');
  assert.throws(() => renderTemplate(bodyCdata, ['保留']), status400);
  const headerCdata = doc('正文【　】', {
    'word/header1.xml': `<w:hdr xmlns:w="${wordNamespace}"><w:p><w:r><w:t><![CDATA[页眉旧案]]></w:t></w:r></w:p></w:hdr>`,
  });
  assert.throws(() => parseTemplate(headerCdata), status400);
  const comment = doc('正文【　】</w:t></w:r><!--<w:r><w:t>旧案秘密</w:t></w:r>--><w:r><w:t>');
  assert.throws(() => renderTemplate(comment, ['保留']), status400);
});

test('正文可见特殊元素不得绕过 line 预览并原样透传导出', () => {
  for (const fragment of ['<w:sym w:font="Wingdings" w:char="F0FC"/>', '<w:noBreakHyphen/>', '<w:softHyphen/>']) {
    const input = doc(`正文【　】</w:t></w:r><w:r>${fragment}</w:r><w:r><w:t>`);
    assert.throws(() => renderTemplate(input, ['保留']), status400, fragment);
  }
});

test('标准 XML 声明和普通 w:t 正文继续可解析并填写', () => {
  const files = unzipSync(doc('普通文字【　】'));
  files[key] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${strFromU8(files[key])}`);
  const input = Buffer.from(zipSync(files));
  assert.deepEqual(parseTemplate(input), ['普通文字【　】']);
  const xml = strFromU8(unzipSync(renderTemplate(input, ['内容']))[key]);
  assert.match(xml, /普通文字内容/);
});

test('多角色槽位身份段不得被 parties 整段替换而丢失其他角色', () => {
  for (const text of ['原告：【　】被告：【　】', '原告：【　】及被告：【　】'])
    assert.throws(() => renderTemplate(doc(text), ['甲', '乙'], { '0': ['甲', '甲二'] }), status400, text);
});

test('整段身份不能掩盖非身份栏、重复角色或不确定内容，逐栏填写保留金额与空位', () => {
  const mixed = '原告：【姓名】，申请金额：【金额】元。';
  for (const text of [mixed, '原告：【姓名】、原告：【姓名】', '原告 ：【姓名】', '原告：【金额】',
    '原告：【姓名】，其他事项', '原告：【姓名】，委托代理人：【姓名】', '原告：【姓名】，住所地：【电话】']) {
    const values = Array.from(text.matchAll(/【/g), () => '');
    assert.throws(() => renderTemplate(doc(text), values, { 0: ['甲'] }), status400, text);
  }
  for (const value of ['', '123']) {
    const xml = strFromU8(unzipSync(renderTemplate(doc(mixed), ['甲', value]))[key]);
    assert.ok(xml.includes('原告：甲，申请金额：' + (value || '【金额】') + '元。'));
  }
  const pure = doc('原告：【姓名】，住所地：【住所地】，身份证号码：【　】。');
  const xml = strFromU8(unzipSync(renderTemplate(pure, ['', '', ''], { 0: ['甲', '乙'] }))[key]);
  assert.match(xml, /原告：甲.*原告：乙/);
});

test('仅纯身份段接受角色内和冒号前的 Word 制表符，逐栏保留制表且整段角色完整', () => {
  const tab = '</w:t><w:tab/><w:t>';
  for (const head of ['原\t告：', '原告\t：', '原告：\t', '被\t申请人\t:', '申\t请\t执行人\t：']) {
    const role = head.replace(/[\t：:]/g, '');
    const line = head + '【姓名】，住所地：【住所地】。';
    const source = doc(line.replaceAll('\t', tab));
    assert.deepEqual(parseTemplate(source), [line]);
    const separate = strFromU8(unzipSync(renderTemplate(source, ['甲', '甲街']))[key]);
    assert.ok(separate.includes(head.replaceAll('\t', tab) + '甲，住所地：甲街。'));
    const whole = strFromU8(unzipSync(renderTemplate(source, ['', ''], { 0: ['乙，住所地：乙街。'] }))[key]);
    assert.ok(whole.includes('<w:t>' + role + '：乙，住所地：乙街。</w:t>'));
    for (const tail of ['【姓名】，金额：【金额】元', '【姓名】、【单位名称】', '【姓名】，被告：【姓名】'])
      assert.throws(() => renderTemplate(doc(head.replaceAll('\t', tab) + tail), ['', ''], { 0: ['乙'] }), status400);
  }
  for (const head of ['原 告：', '原告 ：', '原\n告：', '原告\n：', '反诉原\t告：'])
    assert.throws(() => renderTemplate(doc(head + '【姓名】'), [''], { 0: ['甲'] }), status400);
});

test('单一长角色前缀的完整身份段继续支持多方当事人整段替换', () => {
  for (const role of ['申请执行人', '被申请人', '被上诉人']) {
    const out = renderTemplate(doc(`${role}：【　】`), [''], { '0': ['甲', '乙'] });
    const xml = strFromU8(unzipSync(out)[key]);
    assert.match(xml, new RegExp(`${role}：甲`));
    assert.match(xml, new RegExp(`${role}：乙`));
  }
});
