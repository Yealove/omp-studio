import { expect, it } from "vitest";
import { conversationProvider } from "./conversationProvider";

it("uses the live snapshot provider instead of a vendor/model telemetry selector", () => {
  expect(
    conversationProvider({
      liveSessionId: "s1",
      liveProvider: "commandcode",
      requestedModel: "deepseek/deepseek-v4.1-flash",
    }),
  ).toBe("commandcode");
});

it("uses the live provider when the live session is explicitly viewed", () => {
  expect(
    conversationProvider({
      liveSessionId: "s1",
      viewedSessionId: "s1",
      liveProvider: "commandcode",
      servedModel: "deepseek/deepseek-v4.1-flash",
    }),
  ).toBe("commandcode");
});

it("does not attribute a historical session to the live provider", () => {
  expect(
    conversationProvider({
      liveSessionId: "s1",
      viewedSessionId: "s0",
      liveProvider: "commandcode",
      requestedModel: "deepseek/deepseek-v4.1-flash",
    }),
  ).toBe("deepseek");
});

it("falls back from served to requested selector and then to undefined", () => {
  expect(conversationProvider({ servedModel: "openai/gpt-5", requestedModel: "deepseek/x" })).toBe("openai");
  expect(conversationProvider({ requestedModel: "deepseek/x" })).toBe("deepseek");
  expect(conversationProvider({})).toBeUndefined();
});
