// Conversation state belongs to one in-memory workspace. Never silently resend a question.
export function freshThread(draft="") {
  return { messages: [], conversationId: "", draft, busy: false, status: null, independent: true };
}

// A draft is always visible and editable before the user presses Send.
export function previousQuestion(messages) {
  for(let i=messages.length-1;i>0;i--) {
    if(messages[i].role==="bot"&&!messages[i].failed&&messages[i-1].role==="user")
      return messages[i-1].text;
  }
  return "";
}

export function withContext(previous, question) {
  const prefix="上一个问题："+previous+"\n追问：";
  if(!previous||question.startsWith(prefix))return question;
  return prefix+question;
}

export function chatStatus(data) {
  return { hasCas: !!data.hasCas, ready: !!data.loggedIn, phase: data.casState || "",
    current: Number(data.chatVersion)>=2, externalOnly: data.configured===false && !data.loggedIn };
}

export function describeStatus(status) {
  if(!status) return "正在检查连接…";
  if(status.unknown) return "暂时无法读取 AI 连接状态";
  if(status.externalOnly) return "本机未配置校方 AI 接口，请前往官网提问";
  if(status.ready) return "已取得 AI 授权";
  if(status.phase==="restored") return "本机保存的认证状态待确认";
  if(status.phase==="pending") return "一站式待确认，AI 授权尚未确认";
  if(status.hasCas) return "一站式已登录，发送时连接学校 AI";
  return "请先在信息中心完成统一认证";
}

export function acceptReply(thread, data, question) {
  if(data?.state==="ok" && typeof data.reply==="string" && data.reply.trim()){
    const id=String(data.conversationId||(!thread.independent&&thread.conversationId)||"");
    thread.conversationId=id;
    thread.messages.push({role:"bot",text:data.reply.trim(),standalone:!id&&!thread.independent});
    thread.status={...thread.status,unknown:false,ready:true};
    return;
  }
  const expired=data?.code==="ai_expired";
  const needLogin=data?.state==="need_login" && !expired;
  if(needLogin || expired || data?.code==="ai_connect") {
    thread.status={...thread.status,ready:false,hasCas:!needLogin && !!thread.status?.hasCas,
      phase:needLogin?"idle":thread.status?.phase};
  }
  const info=data?.diagnostic||{};
  const continued=!!thread.conversationId&&!thread.independent;
  const chunks=[continued?"续聊":"独立提问"];
  if(Number.isInteger(info.http))chunks.push("HTTP "+info.http);
  if(Number.isInteger(info.events))chunks.push("收到 "+info.events+" 条事件");
  if(info.malformed>0)chunks.push("解析失败 "+info.malformed+" 条");
  const fallback=data?.state==="ok"?"本次没有收到可显示的回答。请保留问题，稍后再试。":"未收到有效回答，原问题已保留。";
  const reset=continued&&thread.status?.current&&["empty_reply","thread_rejected","unknown_format"].includes(data?.code);
  if(reset){thread.independent=true;thread.conversationId="";}
  thread.messages.push({role:"bot",failed:true,text:data?.message || fallback,question,needLogin,reset,
    detail:chunks.join(" · "),canRestart:continued&&!needLogin&&!!thread.status?.current});
  if(!thread.draft)thread.draft=question;
}

export async function askAssistant(workspace, post, text) {
  const thread=workspace.assistantChat;
  const question=String(text??thread.draft).trim();
  if(!question||thread.busy||thread.status?.externalOnly)return;
  thread.busy=true;
  thread.draft="";
  thread.messages.push({role:"user",text:question});
  try {
    const reply=await post("/api/ai/chat",{message:question,conversationId:thread.independent?"":thread.conversationId});
    if(thread!==workspace.assistantChat)return;
    if(reply?.code==="account_changed"){
      workspace.assistantChat=freshThread();
      return;
    }
    acceptReply(thread,reply,question);
  }catch(error){
    if(thread===workspace.assistantChat)acceptReply(thread,{state:"error",message:
      error?.status?"本机 AI 接口返回 HTTP "+error.status+"，未自动重发。":"与本机服务的连接中断，问题可能已送达。未自动重发。"},question);
  }finally{thread.busy=false;}
}
