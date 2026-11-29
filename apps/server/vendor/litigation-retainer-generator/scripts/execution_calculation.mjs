import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export async function artifactRuntime(){
 const dirs=[process.env.ARTIFACT_TOOL_NODE_MODULES,path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules')].filter(Boolean);
 let last;
 for(const dir of dirs){try{return await import(pathToFileURL(createRequire(path.join(dir,'__execution__.cjs')).resolve('@oai/artifact-tool')).href);}catch(err){last=err;}}
 try{return await import('@oai/artifact-tool');}catch{throw new Error('找不到@oai/artifact-tool，请配置ARTIFACT_TOOL_NODE_MODULES。'+(last?.message||''));}
}

export async function buildCalculation(p,template=path.join(root,'assets/execution/执行金额计算表_空表.xlsx')){
 const {FileBlob,SpreadsheetFile}=await artifactRuntime();
 const wb=await SpreadsheetFile.importXlsx(await FileBlob.load(template));
 const sh=wb.worksheets.getItemAt(0);
 sh.getRange('B2:E35').clear({applyTo:'contents'});
 const put=(cell,value)=>sh.getRange(cell).values=[[value??null]];
 const formula=(cell,value)=>sh.getRange(cell).formulas=[[value]];
 const day=(cell,value)=>{put(cell,value?new Date(value+'T00:00:00Z'):null);sh.getRange(cell).setNumberFormat('yyyy-mm-dd');};
 const merge=(range)=>{sh.getRange(range).unmerge();sh.getRange(range).merge();};
 sh.showGridLines=false;
 sh.getRange('B2:E35').format.font={name:'宋体',size:14,color:'#000000'};
 sh.getRange('B2:E35').format.verticalAlignment='center';
 sh.getRange('B3:E35').format.rowHeight=30;
 sh.getRange('B3:E35').format.wrapText=true;
 sh.getRange('B2:E2').format.rowHeight=46;
 sh.getRange('B2:C2').format.font={bold:true,size:16};
 put('B2','执行金额计算表（律师核对稿）');merge('D2:E2');put('D2',p.case_number||'案号待核实');
 const labels=['借款本金（剩余金额）','判决明确的固定利息（剩余金额）','给付申请人的其他费用（剩余金额）','向法院缴纳或退还费用（不并入）','一般债务利息（按下表计算）','加倍部分债务利息（按下表计算）','合计'];
 sh.getRange('B3:B9').values=labels.map(v=>[v]);
 formula('C3','=IF(ISNUMBER(E5),E5,"待核实")');put('C4',p.review_required?'待核实':(p.remaining_fixed_interest??'待核实'));
 formula('C5','=IF(ISNUMBER(E6),E6,"待核实")');put('C6',p.review_required?'待核实':0);
 formula('C7','=E13');formula('C8','=E23');formula('C9','=IF(COUNT(C3:C8)=6,SUM(C3:C8),"待核实")');
 sh.getRange('C3:C9').setNumberFormat('#,##0.00');
 sh.getRange('C3:C9').format.horizontalAlignment='right';
 sh.getRange('B9:C9').format.fill='#FFF2CC';
 sh.getRange('D3:D8').values=[['判决本金（元）'],['履行核对'],['剩余本金（元）'],['剩余给付费用（元）'],['判决给付费用（元）'],['履行依据']];
 put('E3',p.principal_award);put('E4',p.performance_status||'待核实');put('E5',p.remaining_principal);put('E6',p.remaining_costs);put('E7',p.costs_award);put('E8',p.performance_source||'待核实');
 sh.getRange('E3:E7').setNumberFormat('#,##0.00');sh.getRange('D8:E8').format.rowHeight=58;
 merge('B10:E10');put('B10','黄色单元格供核实后填写；缺项结果保留“待核实”。部分还款需按实际期间分段核算。');
 put('B11','一般债务利息明细');sh.getRange('B11:E11').format.font={bold:true};
 sh.getRange('B12:E12').values=[['时间段','天数','年利率','金额（单位：元）']];
 formula('B13','=IF(AND(ISNUMBER(C16),ISNUMBER(E16)),TEXT(C16,"yyyy-mm-dd")&" 至 "&TEXT(E16,"yyyy-mm-dd"),"起止日期待核实")');
 const days=(start,end,convention)=>`=IF(AND(ISNUMBER(${start}),ISNUMBER(${end})),IF(${end}<${start},"截止早于起算日",IF(${convention}="含首尾日",${end}-${start}+1,IF(${convention}="不含起算日",${end}-${start},"计日口径待核实"))),"待核实")`;
 formula('C13',days('C16','E16','C17'));put('D13',p.annual_rate);sh.getRange('D13:D14').setNumberFormat('0.00%');
 formula('E13','=IF(AND(C18="期间未还款",COUNT(C15,E15,D13,C13)=4),IF(AND(C15>=0,D13>=0,OR(E15=360,E15=365)),ROUND(C15*D13/E15*C13,2),"基数或年天数错误"),"待核实")');
 put('E14','计息本金 × 年利率 ÷ 年折算天数 × 天数');
 sh.getRange('E13').setNumberFormat('#,##0.00');sh.getRange('E14').format.font={size:12,color:'#666666'};
 put('B15','计息本金（元）');put('C15',p.ordinary_base);put('D15','年折算天数');put('E15',p.annual_day_basis);
 put('B16','起算日期');day('C16',p.ordinary_start);put('D16','暂计截止日期');day('E16',p.as_of_date);
 put('B17','首尾计日口径');put('C17',p.ordinary_day_count||'待核实');put('D17','年天数依据');put('E17',p.basis_source||'待核实');
 put('B18','期间履行核对');formula('C18','=E4');put('D18','基数变化处理');put('E18','有还款或基数变化时另行分段核算');
 merge('B19:E19');put('B19','利息基数按判项和履行记录核对，不能用当前剩余本金回算全部历史期间。');
 put('B21','加倍部分债务利息明细');sh.getRange('B21:E21').format.font={bold:true};
 sh.getRange('B22:E22').values=[['时间段','天数','日利率','金额（单位：元）']];
 formula('B23','=IF(AND(ISNUMBER(C26),ISNUMBER(E26)),TEXT(C26,"yyyy-mm-dd")&" 至 "&TEXT(E26,"yyyy-mm-dd"),"起止日期待核实")');
 formula('C23',days('C26','E26','C27'));formula('D23','=E25');sh.getRange('D23:D24').setNumberFormat('0.0000%');
 formula('E23','=IF(AND(C29="已核实",C18="期间未还款",COUNT(C25,E25,C23,C28,C26)=5),IF(AND(C25>=0,C28<=C26,C26>=DATE(2014,8,1)),ROUND(C25*E25*C23,2),"基数或起算日需核对"),"待核实")');
 sh.getRange('E23').setNumberFormat('#,##0.00');put('E24','未清偿计息基数 × 日利率 × 天数');sh.getRange('E24').format.font={size:12,color:'#666666'};
 put('B25','加倍计息基数（不含一般利息，元）');put('C25',p.delay_base);put('D25','日利率');put('E25',0.000175);sh.getRange('E25').setNumberFormat('0.0000%');
 put('B26','加倍部分起算日期');day('C26',p.delay_start);put('D26','暂计截止日期');formula('E26','=IF(ISNUMBER(E16),E16,"待核实")');sh.getRange('E26').setNumberFormat('yyyy-mm-dd');
 put('B27','首尾计日口径');put('C27',p.delay_day_count||'待核实');put('D27','基数及起算依据');put('E27',p.delay_source||'待核实');
 put('B28','判决生效日期');day('C28',p.effective_date);put('D28','生效依据');put('E28',p.effective_source||'待核实');
 put('B29','加倍计息条件及排除期间已核实');put('C29',p.delay_reviewed||'待核实');merge('D29:E29');put('D29','须核实起算日、计息基数、履行情况及应扣除的不计息期间。');
 merge('B30:E30');put('B30','加倍部分直接使用日万分之一点七五，不先折成年利率。生效日不明时暂不计算。');
 merge('B31:E31');put('B31',p.source_note||'来源待补充');
 merge('B32:E32');put('B32','规则来源：最高人民法院法释〔2014〕8号第一至三条。https://www.court.gov.cn/fabu/xiangqing/6628.html');
 merge('B33:E33');put('B33','每段金额四舍五入至分后汇总；本表保留模板的单段结构，多次还款、利率变化或中止计息须另行逐段核算。');
 for(const cell of ['E4','E5','E6','E8','C15','E15','C16','E16','C17','E17','C25','C26','C27','C28','E27','E28','C29'])sh.getRange(cell).format.fill='#FFF2CC';
 for(const cell of ['C17','C27'])sh.getRange(cell).dataValidation={rule:{type:'list',values:['待核实','含首尾日','不含起算日']}};
 sh.getRange('E4').dataValidation={rule:{type:'list',values:['待核实','期间未还款','需分段核算','已履行，利息另核','判项待逐项核对']}};
 sh.getRange('C29').dataValidation={rule:{type:'list',values:['待核实','已核实']}};
 for(const range of ['B10:E10','B19:E19','B30:E33'])sh.getRange(range).format.font={size:12,color:'#555555'};
 for(const range of ['B17:E18','B27:E29'])sh.getRange(range).format.rowHeight=58;
 sh.getRange('B31:E33').format.rowHeight=42;
 sh.getRange('C13:C14').format.wrapText=true;sh.getRange('C23:C24').format.wrapText=true;
 sh.getRange('B2:E33').conditionalFormats.addCustom('B2="待核实"',{font:{color:'#9C0006'}});
 wb.recalculate();
 return {wb,sh,SpreadsheetFile};
}

async function main(){
 const args=process.argv.slice(2);const arg=(name)=>args[args.indexOf(name)+1];
 const input=args.includes('--input')?JSON.parse(await fs.readFile(arg('--input'),'utf8')):{};
 const {wb,SpreadsheetFile}=await buildCalculation(input,args.includes('--template')?arg('--template'):undefined);
 if(args.includes('--preview')){
  const out=arg('--preview');await fs.mkdir(out,{recursive:true});
  for(const [name,range] of [['汇总与一般利息','B2:E19'],['加倍部分利息','B21:E33']]){
   const preview=await wb.render({sheetName:'Sheet1',range,scale:1,format:'png'});
   await fs.writeFile(path.join(out,name+'.png'),new Uint8Array(await preview.arrayBuffer()));
  }
 }
 const errors=await wb.inspect({kind:'match',searchTerm:'#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!',options:{useRegex:true,maxResults:20},maxChars:2000});
 if(/"kind":"match"/.test(errors.ndjson))throw new Error('计算表公式异常：'+errors.ndjson);
 const outputPath=arg('--output');const output=await SpreadsheetFile.exportXlsx(wb);await output.save(outputPath);
 // The runtime emits an internal inspection sidecar; it is not a deliverable.
 await fs.rm(outputPath+'.inspect.ndjson',{force:true});
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.message);process.exitCode=1;});
