export function recordValue(item) {
  switch (item?.state) {
    case "empty": return "暂无记录";
    case "pending": return Number.isInteger(item.totalCount) ? item.totalCount + " 条申请" : "结果待核对";
    case "ok": return Number.isInteger(item.totalCount) ? item.totalCount + " 项" : "已读取";
    case "unavailable": return "暂不可用";
    case "not_connected": return "未接入";
    case "partial": return "部分记录";
    default: return "未读取";
  }
}

export function syncStatus({loading, data, error}) {
  if (loading) return {text:"正在读取个人记录…", tone:"busy"};
  if (error) return {text:"暂时无法读取学工数据，请稍后重试", tone:"warn"};
  if (data?.state === "need_login") return {text:"完成统一认证后可读取个人学时与申请记录", login:true};
  if (data?.state === "unconfirmed") return {text:"门户登录待确认，请检查统一认证状态", login:true};
  if (data?.state === "ok" || data?.state === "partial") {
    const time = data.updatedAt && new Date(data.updatedAt * 1000).toLocaleString("zh-CN",
      {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
    const partial = data.state === "partial" ||
      ["awards","honors","evaluation","achievements"].some(key => ["unavailable","partial"].includes(data.items?.[key]?.state));
    const label = partial ? "仅获取部分数据" : "已读取";
    return {text:[label, data.fromCache ? "缓存" : "", time].filter(Boolean).join(" · "),
      tone:partial ? "warn" : "good", showItems:true};
  }
  return {text:data?.note || "暂时无法读取学工数据，请稍后重试", tone:"warn"};
}
