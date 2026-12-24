import { test } from "node:test";
import assert from "node:assert/strict";
import { gradePoint, estimateCourse, evaluateAward } from "../frontend/src/features/campus/bonus.js";

const award = patch => evaluateAward({type:"A++",rank:"n1",unit:"yes",role:"winner",...patch});

test("course points distinguish school competition tiers and award ranks", () => {
  for (const [type, expected] of Object.entries({"A++":[15,12,10,5,10,8],"A+":[12,10,8,null,8,6],A:[null,null,null,null,null,null],B:[8,8,8,null,5,null]})) {
    assert.deepEqual(["n1","n2","n3","n4","p1","p2"].map(rank=>award({type,rank}).points),expected);
  }
  assert.deepEqual(["p3","campus","college"].map(rank=>award({rank}).credits),[2,1,0.5]);
  assert.equal(award({role:"athlete"}).points,null);
  assert.equal(award({credited:true}).credits,null);
  assert.equal(award({unit:"exception"}).points,null);
  assert.equal(award({unit:"no"}).credits,null);
  assert.equal(award({rank:"success"}).points,5);
});

test("research credits and points are independent and depend on role", () => {
  for (const type of ["software","utility"]) {
    const result = award({type,role:"holder"});
    assert.equal(result.credits,1);
    assert.equal(result.points,null);
  }
  assert.equal(award({type:"invention",role:"first"}).points,12);
  assert.equal(award({type:"invention",role:"other"}).points,null);
  assert.equal(award({type:"paper",role:"other",rank:"major"}).credits,null);
  assert.deepEqual(["major","first","second","third","other"].map(rank=>award({type:"paper",role:"first",rank}).points),[12,10,8,5,null]);
  assert.equal(award({type:"paper",role:"first",rank:"other"}).credits,0.5);
});

test("grade points at each boundary", () => {
  assert.deepEqual([-1,0,59,60,64,65,70,75,80,85,90,94,95,99,100,101,84.5].map(gradePoint),[null,0,0,1,1,1.5,2,2.5,3,3.5,4,4,4.5,4.5,5,null,null]);
});

test("cap, GPA delta, zero gain and incomplete entries", () => {
  const form={score:"83",highest:"87",credit:"3",total:"120",course:true};
  assert.deepEqual(estimateCourse(form,6),{from:83,to:87,before:3,after:3.5,used:4,delta:0.0125});
  assert.equal(estimateCourse({...form,highest:"83"},6).delta,0);
  assert.equal(estimateCourse({...form,course:false},6),null);
  assert.equal(estimateCourse(form,null),null);
  assert.ok(estimateCourse({...form,highest:"82"},6).error);
  assert.ok(estimateCourse({...form,score:""},6).error);
  assert.ok(estimateCourse({...form,total:"1"},6).warning);
});
