import { describe, expect, it } from "vitest";
import { guessTextLanguage } from "@/lib/text-language";

describe("guessTextLanguage", () => {
  it("finds Chinese, tells Japanese apart, and leaves Latin text and short Han quotes unknown", () => {
    expect(guessTextLanguage("袋鼠是澳大利亚最有名的动物之一。它们用强壮的后腿跳跃，每小时可以跑五十多公里。")).toBe("zh");
    expect(guessTextLanguage("Wallaby 是一个开源的稍后阅读应用，支持 Android 和 iOS 客户端，也可以在浏览器里朗读文章。")).toBe("zh");
    expect(guessTextLanguage("カンガルーはオーストラリアで最も有名な動物の一つです。後ろ足で跳ねます。")).toBe("ja");
    expect(guessTextLanguage("The word 袋鼠 means kangaroo, and this sentence is mostly English with a short quote.")).toBeNull();
    expect(guessTextLanguage("")).toBeNull();
  });
});
