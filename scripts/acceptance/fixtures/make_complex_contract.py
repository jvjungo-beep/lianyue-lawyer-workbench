from docx import Document
from docx.shared import Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
import sys
out = sys.argv[1]
doc = Document()
doc.core_properties.title = '合成设备采购与安装合同（复杂格式验收）'
doc.core_properties.author = '工作台验收'
section = doc.sections[0]
section.header.paragraphs[0].text = '合成合同验收页眉 · 仅供本地测试'
section.footer.paragraphs[0].text = '合成页脚 · 第1页示例（不参与正文保证）'
p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run('合成设备采购与安装合同'); r.bold = True; r.font.size = Pt(18)
doc.add_paragraph('合同编号：HARNESS-ACCEPT-20261218（合成，不得用于真实交易）')
doc.add_paragraph('甲方（需方）：合成甲科技有限公司')
doc.add_paragraph('乙方（供方）：合成乙设备有限公司')
doc.add_paragraph('鉴于双方拟就合成设备采购与安装开展合作，根据《中华人民共和国民法典》等法律法规，经平等协商，订立本合同，共同遵守。')
doc.add_paragraph('第一条 合同标的与价款')
doc.add_paragraph('本合同总价款为人民币1000000元（大写：壹佰万元整），包含设备、运输、安装、调试、培训与税费。')
doc.add_paragraph('第二条 责任限制')
p = doc.add_paragraph()
r = p.add_run('乙方对任何损失'); r.bold = True
p.add_run('概不负责。')
doc.add_paragraph('第三条 违约责任')
doc.add_paragraph('任何一方违约的，应向守约方支付违约金，违约金为合同总价款的50%，即人民币500000元；违约金不足以弥补损失的，违约方还应赔偿差额。')
doc.add_paragraph('第四条 付款安排')
doc.add_paragraph('甲方应于设备验收合格并收到合法有效发票后30日内支付全部价款。')
doc.add_paragraph('具体付款节点如下表（合成表格）：')
table = doc.add_table(rows=1, cols=4)
table.style = 'Table Grid'
headers = ['付款节点', '比例', '金额（元）', '付款条件']
for i, text in enumerate(headers):
    table.rows[0].cells[i].text = text
for row in [('预付款', '30%', '300000', '合同生效并收到发票'), ('到货款', '50%', '500000', '设备到货并验收'), ('质保金', '20%', '200000', '质保期届满且无质量问题')]:
    cells = table.add_row().cells
    for i, text in enumerate(row): cells[i].text = text
doc.add_paragraph('表格附注：本合同期满后自动续期三年，任何一方均无权提出终止。')
doc.add_paragraph('第五条 保密')
doc.add_paragraph('双方对履约中知悉的商业秘密承担保密义务，未经对方书面同意不得向第三方披露。')
doc.add_paragraph('第六条 争议解决')
doc.add_paragraph('因本合同引起的争议，双方应友好协商解决；协商不成的，任何一方均可向合同签订地有管辖权的人民法院提起诉讼。')
doc.add_paragraph('第七条 其他')
doc.add_paragraph('本合同一式两份，甲乙双方各执一份，自双方签字或盖章之日起生效。附件与本合同具有同等法律效力。')
doc.add_paragraph('甲方（盖章）：合成甲科技有限公司')
doc.add_paragraph('乙方（盖章）：合成乙设备有限公司')
doc.add_paragraph('签订日期：2026年12月18日')
doc.save(out)
print(out)
