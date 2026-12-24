// Records remain in the current account workspace. Nothing is sent to a language model.
export const kinds = ["奖学金","荣誉称号","学科竞赛","其他成果"];
const emptyHint=/暂无(?:奖学金|荣誉称号)?申请记录|暂无获奖记录|暂无相关记录/;
const clean = value=>String(value??"").trim().replace(/\s+/g," ");
export const recordKey = row=>[row.kind,row.name,row.level,row.date].map(clean).join("｜");
export function extractRecords(text,kind) {
  const lines=String(text??"").replace(/\r/g,"").split("\n").filter(s=>s.trim());
  if(lines.length>500 || String(text??"").length>100000)return {error:"请分批导入，每批不超过 500 行。"};
  if(emptyHint.test(text)&&!lines.some(r=>r.split("\t").length>=3))return {rows:[],empty:true};
  const separator=String(text??"").includes("\t")?"\t":",";
  const data=lines.map(r=>r.split(separator).map(clean));
  const namePattern=/^(奖学金名称|荣誉称号名称|获奖名称|竞赛名称|奖项名称|奖项|项目名称|成果名称)$/;
  const h=data.findIndex(row=>row.some(s=>namePattern.test(s)));
  const header=data[h]||[];
  if(h<0)return {error:"请连同表头复制表格，至少包含「奖项名称」一列。单个奖项也可以直接添加。"};
  if(header.some(s=>/^(学号|身份证号|学生姓名|姓名)$/.test(s)))return {error:"请只导入本人记录，去掉姓名、学号等身份列。公示名单请用「查询我的公示」。"};
  const col=exp=>header.findIndex(s=>exp.test(s));
  const title=col(namePattern),level=col(/^(等级名称|奖项等级|获奖等级|级别|等级|奖级)$/);
  const date=col(/^(获奖时间|获奖日期|学年|日期|年度|获奖学年|颁发时间)$/), status=col(/^(审核状态|申请状态|获奖状态|状态|评审结果)$/);
  const rows=[],seen=new Set();let skipped=0;
  for (const row of data.slice(h+1)) {
    const name=clean(row[title]),state=clean(row[status]);
    if(row.length!==header.length||!name||name.length>120||namePattern.test(name)||/未通过|未获|驳回|撤销|失效|撤回|未入选|审核中|待审核|已取消|退回|未批准|不通过/.test(state)){skipped++;continue;}
    const record={name,level:clean(row[level]).slice(0,40),date:clean(row[date]).slice(0,24),kind,
      confirmed:false,source:"表格导入",status:state.slice(0,18)};
    const key=recordKey(record);
    if(seen.has(key)){skipped++;continue;}
    seen.add(key);rows.push(record);
  }
  return {rows,skipped};
}
export function resumeText(book,style="resume") {
  const p=book.profile||{};
  const awards=book.records.filter(a=>a.confirmed&&a.selected!==false);
  const education=[clean(p.college),clean(p.major)].filter(Boolean).join(" · ");
  const label=a=>[a.name,a.level].map(clean).filter(Boolean).join(" ");
  const role=clean(book.role), work=clean(book.evidence), skill=clean(book.focus), note=clean(book.notes);
  const academic=[p.gpa&&"教务绩点 "+p.gpa,p.passed&&"已通过 "+p.passed+" 门课程"].filter(Boolean).join("，");
  if(!education&&!academic&&!work&&!skill&&!awards.length&&!note)return "";
  if(style==="intro"){
    const parts=[education&&"我就读于浙江师范大学"+[p.college,p.major].filter(Boolean).join("")+"。",
      role&&"我希望应聘"+role+"岗位。",academic&&academic+"。",skill&&"我的技能包括"+skill+"。",
      work&&work.replace(/[。！]+$/,"")+"。",awards.length?"我曾获得"+awards.map(label).join("、")+"。":"",note];
    return parts.filter(Boolean).join("");
  }
  const sections=[role&&"求职意向　"+role,
    (education||academic)&&["教育背景",["浙江师范大学",education].filter(Boolean).join("　"),academic].filter(Boolean).join("\n"),
    skill&&"专业技能\n"+skill,work&&"项目与实践\n"+work,
    awards.length?"获奖与荣誉\n"+awards.map(a=>"• "+[a.date,label(a)].filter(Boolean).join("　")).join("\n"):"",
    note&&"个人补充\n"+note];
  return sections.filter(Boolean).join("\n\n");
}
export function rankCheck(rank,size) {
  if(!/^[1-9]\d{0,4}$/.test(rank)||!/^[1-9]\d{0,4}$/.test(size)||Number(rank)>Number(size))return null;
  const limit=Math.floor(Number(size)*3/10);
  return {limit,miss:Math.max(0,Number(rank)-limit),ratio:Number((Number(rank)/Number(size)*100).toFixed(2))};
}
export function schoolFirstPrizes(records) {
  return records.filter(a=>a.kind==="奖学金"&&a.confirmed&&
    /^(?:浙江师范大学|校级|校)(?:优秀学生|优秀)?(?:一等奖学金|奖学金一等(?:奖)?)$/.test((a.name+a.level).replace(/\s/g,""))).length;
}
