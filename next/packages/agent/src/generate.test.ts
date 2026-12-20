import { describe, expect, test } from "bun:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
} from "@earendil-works/pi-ai";
import { createTextGenerator, type TextGeneratorDeps } from "./generate.ts";

function setup() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const deps: TextGeneratorDeps = { models, model: faux.getModel() };
  return { faux, generator: createTextGenerator(deps) };
}

describe("createTextGenerator", () => {
  test("返回单轮生成的纯文本", async () => {
    const { faux, generator } = setup();
    faux.setResponses([fauxAssistantMessage([fauxText("好耶"), fauxText("！")])]);

    const text = await generator.generate({
      system: "你是类脑娘",
      messages: [{ role: "user", text: "你好" }],
    });

    expect(text).toBe("好耶！");
  });

  test("模型 error 时抛出 errorMessage", async () => {
    const { faux, generator } = setup();
    faux.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "网关超时" }),
    ]);

    await expect(
      generator.generate({ system: "系统", messages: [{ role: "user", text: "hi" }] }),
    ).rejects.toThrow("网关超时");
  });
});
