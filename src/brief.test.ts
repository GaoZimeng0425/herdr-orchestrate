import { describe, expect, test } from "bun:test";
import { acceptanceItems } from "./brief";

describe("acceptanceItems", () => {
  test("bulleted lines under the heading are one item each, without the bullet", () => {
    const brief = [
      "GOAL        出评估报告",
      "ACCEPTANCE  - proposal/design/spec delta/tasks 齐全，openspec validate --strict 通过。",
      "            - 给 owner 的方案说明写进 results/A-plan.md。",
      "VERIFY      just check",
    ].join("\n");
    expect(acceptanceItems(brief)).toEqual([
      "proposal/design/spec delta/tasks 齐全，openspec validate --strict 通过。",
      "给 owner 的方案说明写进 results/A-plan.md。",
    ]);
  });

  test("unbulleted lines aligned under the heading content are separate items", () => {
    const brief = [
      "ACCEPTANCE  orgToDelete 非空时确认页文案提到企业名。",
      "            结果文件含 cause、see_on_phone。",
      "TIMEBOX     1h",
    ].join("\n");
    expect(acceptanceItems(brief)).toEqual(["orgToDelete 非空时确认页文案提到企业名。", "结果文件含 cause、see_on_phone。"]);
  });

  test("a line indented deeper than its item continues that item", () => {
    const brief = ["ACCEPTANCE", "1. 删除按钮只在有权限时出现，", "   没权限时整行不渲染。", "2. 四种语言都有。"].join("\n");
    expect(acceptanceItems(brief)).toEqual(["删除按钮只在有权限时出现，\n没权限时整行不渲染。", "四种语言都有。"]);
  });

  test("checkboxes are dropped like other bullets", () => {
    expect(acceptanceItems("ACCEPTANCE\n- [ ] 保存后列表刷新\n- [x] 取消不写盘")).toEqual(["保存后列表刷新", "取消不写盘"]);
  });

  test("semicolons inside one line do not split it", () => {
    expect(acceptanceItems("ACCEPTANCE  非空时提到企业名；为空时保持原文；四种语言都有。")).toEqual(["非空时提到企业名；为空时保持原文；四种语言都有。"]);
  });

  test("the section stops at the next heading", () => {
    const brief = "ACCEPTANCE  只改 SCOPE 里的文件。\nVERIFY      just check\nACCEPTANCE  不算数";
    expect(acceptanceItems(brief)).toEqual(["只改 SCOPE 里的文件。"]);
  });

  test("a brief without the heading, or with an empty one, yields no items", () => {
    expect(acceptanceItems("GOAL 小活\nSCOPE a.ts\nVERIFY true")).toEqual([]);
    expect(acceptanceItems("GOAL 小活\nACCEPTANCE\n\nVERIFY true")).toEqual([]);
  });
});
