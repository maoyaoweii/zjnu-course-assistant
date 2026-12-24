import { kinds, recordKey } from "./achievements.js";

// Only user-provided award fields. Restoring never asserts an award on a different account.
export function exportRecords(records) {
  const rows=records.map(({kind,name,date,level})=>({kind,name,date,level}));
  return JSON.stringify({format:"zjnu.awards.1",rows},null,2);
}
export function restoreRecords(raw) {
  const invalid="请使用本助手导出的 JSON 获奖清单。";
  if(typeof raw!=="string"||raw.length>512000)throw Error(invalid);
  let data;
  try {data=JSON.parse(raw);}catch{throw Error(invalid);}
  if(data?.format!=="zjnu.awards.1"||!Array.isArray(data.rows)||data.rows.length>1000)throw Error(invalid);
  const rows=new Map();
  for(const item of data.rows){
    if(!kinds.includes(item?.kind)||typeof item.name!=="string"||!item.name.trim()||item.name.length>120||
      typeof item.level!=="string"||item.level.length>40||typeof item.date!=="string"||item.date.length>36)throw Error(invalid);
    const row={kind:item.kind,name:item.name.trim(),date:item.date.trim(),level:item.level.trim(),source:"本地清单",confirmed:false};
    rows.set(recordKey(row),row);
  }
  return [...rows.values()];
}
