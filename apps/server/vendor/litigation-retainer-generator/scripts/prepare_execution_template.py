"""从用户提供的模板与实例合订本提取空表，修复伪网格；不改原件。"""
import argparse
import copy
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from lxml import etree
NS={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
W='{'+NS['w']+'}'
def prepare(source, output):
 with ZipFile(source) as z: parts={i.filename:z.read(i.filename) for i in z.infolist()}
 root=etree.fromstring(parts['word/document.xml']);body=root.find('w:body',NS)
 table=body.find('w:tbl',NS)
 if table is None or len(table.findall('w:tr',NS))!=19:raise ValueError('不是预期的19行空白执行申请表')
 children=list(body);idx=children.index(table)
 titles=[copy.deepcopy(p) for p in children[:idx] if ''.join(p.itertext()).strip() and p.tag==W+'p' and p.xpath('.//w:t',namespaces=NS)]
 trailing=[]
 for p in children[idx+1:]:
  if p.tag==W+'tbl':break
  txt=''.join(p.xpath('.//w:t/text()',namespaces=NS))
  if txt.startswith('申请执行人（签字') or txt.startswith('日期：'):trailing.append(copy.deepcopy(p))
  if len(trailing)==2:break
 sections=root.xpath('.//w:sectPr',namespaces=NS)
 sect=copy.deepcopy(sections[0])
 for p in titles+trailing:
  for s in p.xpath('.//w:sectPr',namespaces=NS):s.getparent().remove(s)
 grid=table.find('w:tblGrid',NS)
 for c in list(grid):grid.remove(c)
 for width in [2384,6964]:etree.SubElement(grid,W+'gridCol',{W+'w':str(width)})
 for row in table.findall('w:tr',NS):
  for e in row.xpath('./w:trPr/w:gridBefore|./w:trPr/w:gridAfter|./w:trPr/w:wBefore|./w:trPr/w:wAfter',namespaces=NS):e.getparent().remove(e)
  cells=row.findall('w:tc',NS)
  for i,cell in enumerate(cells):
   pr=cell.find('w:tcPr',NS)
   for e in pr.findall('w:gridSpan',NS):pr.remove(e)
   if len(cells)==1:etree.SubElement(pr,W+'gridSpan',{W+'val':'2'})
   pr.find('w:tcW',NS).set(W+'w',str(9348 if len(cells)==1 else [2384,6964][i]))
 for x in list(body):body.remove(x)
 for x in titles+[table]+trailing+[sect]:body.append(x)
 parts['word/document.xml']=etree.tostring(root,xml_declaration=True,encoding='UTF-8',standalone=True)
 Path(output).parent.mkdir(parents=True,exist_ok=True)
 with ZipFile(output,'w',ZIP_DEFLATED) as z:
  for name,data in parts.items():z.writestr(name,data)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('output');a=p.parse_args();prepare(a.source,a.output)
