import {test} from "node:test";
import assert from "node:assert/strict";
import {recordValue, syncStatus} from "../frontend/src/features/academic/schoolRecords.js";
import {askAssistant, chatStatus, describeStatus, freshThread} from "../frontend/src/features/academic/chatThread.js";

test("school applications are separate from awards and unavailable is never zero", () => {
  assert.equal(recordValue({state:"pending",totalCount:2}),"2 条申请");
  assert.equal(recordValue({state:"pending"}),"结果待核对");
  assert.equal(recordValue({state:"empty"}),"暂无记录");
  assert.equal(recordValue({state:"unavailable"}),"暂不可用");
  assert.equal(recordValue({state:"ok",totalCount:3}),"3 项");
  assert.equal(recordValue(null),"未读取");
});

test("authentication, partial results and read failures have distinct recovery states", () => {
  for(const state of ["need_login","unconfirmed"]) assert.ok(syncStatus({data:{state}}).login);
  const data = {state:"ok",fromCache:true,items:{honors:{state:"unavailable"}}};
  assert.equal(syncStatus({data}).tone,"warn");
  assert.match(syncStatus({data}).text,/缓存/);
  assert.equal(syncStatus({data:{state:"ok"}}).tone,"good");
  assert.equal(syncStatus({data:{state:"partial"}}).tone,"warn");
  assert.ok(!syncStatus({loading:true,data}).showItems);
  assert.ok(!syncStatus({data,error:"failed"}).showItems);
});

test("unconfigured AI directs the user to the official site without sending the draft",async()=>{
  const thread = freshThread("问题");
  thread.status = chatStatus({configured:false,hasCas:true,chatVersion:2});
  assert.match(describeStatus(thread.status),/官网/);
  await askAssistant({assistantChat:thread},()=>assert.fail("unexpected request"));
  assert.equal(thread.draft,"问题");
  assert.equal(thread.messages.length,0);
});
