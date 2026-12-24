// The API transport can reject a request before the university login flow starts.
// Do not copy response bodies or credentials into browser storage.
export function loginFeedback(error) {
  if (error?.status === 403) {
    return "本机登录接口返回 HTTP 403，登录状态未确认。请检查是否打开了离线演示页，并从助手的本机地址进入。请勿连续提交。";
  }
  if (error instanceof TypeError || error instanceof SyntaxError) {
    return "无法连接本机服务，请检查助手是否正在运行。";
  }
  const message=error?.message || "登录失败，请稍后重试。";
  if (/HTTP 403/.test(message)) {
    return "教务访问受限 · " + message + " 请先在教务官网确认访问状态，暂停重复登录。";
  }
  return message;
}
