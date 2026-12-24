import { useState } from "react";
import { Calculator } from "lucide-react";
import { achievements, competitions, evaluateAward, estimateCourse, journals, ranks } from "./bonus.js";
import { creditGroups, SOFTWARE_ROW } from "./creditTable.js";
import "./bonus.css";

const blank = {type:"",rank:"",unit:"",role:"",credited:false,course:false,score:"",highest:"",credit:"",total:""};
const sample = {...blank,type:"A+",rank:"p2",unit:"yes",role:"winner",course:true,score:"83",highest:"87",credit:"3",total:"120"};

function CreditTable() {
  return <section className="cb-credit" aria-label="双创教育学分对照表">
    <h3>双创教育学分对照表</h3>
    <p className="cb-credit-soft">下表为教务处《本（专）科生创新创业成果奖励办法（修订）》的学分认定口径，仅供速查，最终以学院与教务处审核为准。</p>
    <div className="cb-credit-soft-card">
      <strong>{SOFTWARE_ROW.item}</strong>
      <span className="cb-credit-pill">{SOFTWARE_ROW.credit}</span>
      <small>{SOFTWARE_ROW.note}</small>
    </div>
    {creditGroups.map((group) => (
      <div key={group.title} className="cb-credit-group">
        <h4>{group.title}</h4>
        <table>
          <thead><tr><th>成果类型</th><th>学分认定</th></tr></thead>
          <tbody>
            {group.rows.map((row) => (
              <tr key={row.item}><td>{row.item}</td><td className="cb-credit-pill">{row.credit}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    ))}
  </section>;
}


export function BonusTool() {
  const [form, set] = useState(blank);
  const change = patch => set(previous => ({...previous,...patch}));
  const contest = Object.hasOwn(competitions, form.type);
  const owner = ["utility","software"].includes(form.type);
  const first = form.type === "paper" ? "作者" : "完成人";
  const roles = contest ? {winner:"本人为获奖人",athlete:"获奖人 · 高水平运动员"}
    : owner ? {holder:"证书载明本人"} : {first:"第一"+first,other:"其他"+first};
  const {points,credits,reason} = evaluateAward(form);
  const calc = estimateCourse(form, points);
  const ready = form.type && form.unit && form.role && (!(contest || form.type === "paper") || form.rank);

  function options(key, label, values) {
    return <label>{label}
      <select value={form[key]} onChange={e => {
        const value = e.target.value;
        if (key === "type") set({...blank,type:value});
        else change({[key]:value});
      }}>
        <option value="">请选择</option>
        {Object.entries(values).map(([value,text]) =>
          <option key={value} value={value}>{Array.isArray(text) ? text[0] : text}</option>)}
      </select>
    </label>;
  }
  function numeric(key,label,example) {
    return <label>{label}
      <input autoComplete="off" inputMode={["total","credit"].includes(key) ? "decimal" : "numeric"}
        value={form[key]} placeholder={"如 "+example} maxLength={7}
        onChange={e => change({[key]:e.target.value})}/>
    </label>;
  }
  function check(key,label) {
    return <label className="cb-check"><input type="checkbox" checked={form[key]}
      onChange={e => change({[key]:e.target.checked})}/>{label}</label>;
  }
  return <section className="cb-tool" aria-label="成果奖励试算">
    <div className="cb-head">
      <h3><Calculator size={18} aria-hidden="true"/>成果奖励试算</h3>
      <button type="button" onClick={() => set(sample)}>填入示例</button>
      <button type="button" onClick={() => set(blank)}>清空</button>
    </div>
    <p>单项估算，结果以学院及教务处审核为准。仅在此页面计算，不读取或保存个人成绩。</p>
    <div className="cb-inputs">
      {options("type","成果类型",achievements)}
      {contest && options("rank","获奖等级",ranks)}
      {form.type === "paper" && options("rank","学校认定的期刊等级",journals)}
      {form.type && options("unit","第一署名单位",{
        yes:"浙江师范大学", no:"其他单位", ...(contest ? {exception:"互联网+ 国际赛道 / 挑战杯国赛专项"} : {}),
      })}
      {form.type && options("role","本人身份",roles)}
    </div>
    {form.type && check("credited","该成果已经认定过其他学分")}
    {contest && <p>按学校当期分类选 A++、A+ 或普通 A。B 类仅指学校认定选派的体育或艺术活动。特殊赛道请在单位栏选择对应项。</p>}
    <div aria-live="polite">
      {ready && <div className="cb-summary">
        <div><span>可申请双创教育学分</span><strong>{credits === null ? "不计或待核" : credits+" 学分"}</strong></div>
        <div><span>课程加分表列值</span><strong>{points !== null ? "+"+points+" 分" :
          !reason.startsWith("该项未列") ? "不适用或待核" : "未列加分"}</strong></div>
      </div>}
      {reason && <p className="cb-hint">{reason}</p>}
    </div>
    {points !== null && <>
      {check("course","假设奖励获批，所选课程为成果当学期的百分制课程，非通识、非实践课")}
      {form.course && <div className="cb-inputs">
        {numeric("score","原成绩","83")}{numeric("highest","同课同班同学期最高分","87")}
        {numeric("credit","本课学分（选填）","3")}{numeric("total","计绩点总学分（含本课）","120")}
      </div>}
      {calc && <div aria-live="polite">
        {calc.error ? <p className="cb-hint">{calc.error}</p> : <>
          <div className="cb-summary">
            <div><span>成绩 · 实加 {calc.used} 分</span><strong>{calc.from} → {calc.to}</strong></div>
            <div><span>课程绩点</span><strong>{calc.before.toFixed(1)} → {calc.after.toFixed(1)}</strong></div>
            {calc.delta != null && <div><span>平均绩点增量约</span><strong>+{calc.delta.toFixed(4)}</strong></div>}
          </div>
          {calc.warning && <p className="cb-hint">{calc.warning}</p>}
          <p>假设加分集中用于一门课，不能超过该教学班最高分。计绩点总学分排除 P/NP。平均绩点增量按课程绩点差乘学分占比计算，教务总绩点显示到小数点后两位。</p>
          {calc.from < 60 && <p className="cb-hint">低于 60 分时请单独核实能否加分和通过课程，不能按此结果判断及格。</p>}
        </>}
      </div>}
    </>}
    <details>
      <summary>申报时限与同类奖励如何处理</summary>
      <p>上一学期的课程加分申请通常截至本学期第 2 个教学周周末，学院收件可能更早。带获奖证书、正式发表的论文或授权证明向学院核对。</p>
      <p>同学期竞赛、科研分别取最高一项，两类可合计。同一项目从省赛到国赛可申请差额。双创学分由学院认定，同类证书按最高项认定。</p>
      <p>依据 2024 年起施行的创新创业成果奖励办法和 2025 年 9 月 12 日起施行的学籍细则第十八条。这里不推算综测分。</p>
    </details>
    <CreditTable />
  </section>;
}
