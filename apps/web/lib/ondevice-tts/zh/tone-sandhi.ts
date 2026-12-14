/**
 * Mandarin tone sandhi, ported from misaki's `tone_sandhi.py` (itself adapted from PaddleSpeech,
 * Apache-2.0, Copyright (c) 2021 PaddlePaddle Authors). Finals are pypinyin `FINALS_TONE3`
 * strings: the final followed by its tone digit, 5 for the neutral tone.
 */
import { cut_for_search } from "jieba-wasm/node";

export type Segment = [word: string, pos: string];

const BU = "不";
const YI = "一";
const X_ENG = new Set(["x", "eng"]);

// prettier-ignore
const MUST_NEUTRAL = new Set(
  ("麻烦 麻利 鸳鸯 高粱 骨头 骆驼 马虎 首饰 馒头 馄饨 风筝 难为 队伍 阔气 闺女 门道 锄头 铺盖 铃铛 铁匠 钥匙 里脊 " +
  "里头 部分 那么 道士 造化 迷糊 连累 这么 这个 运气 过去 软和 转悠 踏实 跳蚤 跟头 趔趄 财主 豆腐 讲究 记性 记号 " +
  "认识 规矩 见识 裁缝 补丁 衣裳 衣服 衙门 街坊 行李 行当 蛤蟆 蘑菇 薄荷 葫芦 葡萄 萝卜 荸荠 苗条 苗头 苍蝇 芝麻 " +
  "舒服 舒坦 舌头 自在 膏药 脾气 脑袋 脊梁 能耐 胳膊 胭脂 胡萝 胡琴 胡同 聪明 耽误 耽搁 耷拉 耳朵 老爷 老实 老婆 " +
  "戏弄 将军 翻腾 罗嗦 罐头 编辑 结实 红火 累赘 糨糊 糊涂 精神 粮食 簸箕 篱笆 算计 算盘 答应 笤帚 笑语 笑话 窟窿 " +
  "窝囊 窗户 稳当 稀罕 称呼 秧歌 秀气 秀才 福气 祖宗 砚台 码头 石榴 石头 石匠 知识 眼睛 眯缝 眨巴 眉毛 相声 盘算 " +
  "白净 痢疾 痛快 疟疾 疙瘩 疏忽 畜生 生意 甘蔗 琵琶 琢磨 琉璃 玻璃 玫瑰 玄乎 狐狸 状元 特务 牲口 牙碜 牌楼 爽快 " +
  "爱人 热闹 烧饼 烟筒 烂糊 点心 炊帚 灯笼 火候 漂亮 滑溜 溜达 温和 清楚 消息 浪头 活泼 比方 正经 欺负 模糊 槟榔 " +
  "棺材 棒槌 棉花 核桃 栅栏 柴火 架势 枕头 枇杷 机灵 本事 木头 木匠 朋友 月饼 月亮 暖和 明白 时候 新鲜 故事 收拾 " +
  "收成 提防 挖苦 挑剔 指甲 指头 拾掇 拳头 拨弄 招牌 招呼 抬举 护士 折腾 扫帚 打量 打算 打扮 打听 打发 扎实 扁担 " +
  "戒指 懒得 意识 意思 悟性 怪物 思量 怎么 念头 念叨 别人 快活 忙活 志气 心思 得罪 张罗 弟兄 开通 应酬 庄稼 干事 " +
  "帮手 帐篷 希罕 师父 师傅 巴结 巴掌 差事 工夫 岁数 屁股 尾巴 少爷 小气 小伙 将就 对头 对付 寡妇 家伙 客气 实在 " +
  "官司 学问 字号 嫁妆 媳妇 媒人 婆家 娘家 委屈 姑娘 姐夫 妯娌 妥当 妖精 奴才 女婿 头发 太阳 大爷 大方 大意 大夫 " +
  "多少 多么 外甥 壮实 地道 地方 在乎 困难 嘴巴 嘱咐 嘟囔 嘀咕 喜欢 喇嘛 喇叭 商量 唾沫 哑巴 哈欠 哆嗦 咳嗽 和尚 " +
  "告诉 告示 含糊 吓唬 后头 名字 名堂 合同 吆喝 叫唤 口袋 厚道 厉害 千斤 包袱 包涵 匀称 勤快 动静 动弹 功夫 力气 " +
  "前头 刺猬 刺激 别扭 利落 利索 利害 分析 出息 凑合 凉快 冷战 冤枉 冒失 养活 关系 先生 兄弟 便宜 使唤 佩服 作坊 " +
  "体面 位置 似的 伙计 休息 什么 人家 亲戚 亲家 交情 云彩 事情 买卖 主意 丫头 丧气 两口 东西 东家 世故 不由 下水 " +
  "下巴 上头 上司 丈夫 丈人 一辈 那个 菩萨 父亲 母亲 咕噜 邋遢 费用 冤家 甜头 介绍 荒唐 大人 泥鳅 幸福 熟悉 计划 " +
  "扑腾 蜡烛 姥爷 照顾 喉咙 吉他 弄堂 蚂蚱 凤凰 拖沓 寒碜 糟蹋 倒腾 报复 逻辑 盘缠 喽啰 牢骚 咖喱 扫把 惦记").split(" "),
);

// prettier-ignore
const MUST_NOT_NEUTRAL = new Set(
  ("男子 女子 分子 原子 量子 莲子 石子 瓜子 电子 人人 虎虎 幺幺 干嘛 学子 哈哈 数数 袅袅 局地 以下 娃哈哈 花花草草 留得 " +
  "耕地 想想 熙熙 攘攘 卵子 死死 冉冉 恳恳 佼佼 吵吵 打打 考考 整整 莘莘 落地 算子 家家户户 青青").split(" "),
);

const PUNC = "、：，；。？！“”‘’':,;.?!";

/** Characters Python's `str.isnumeric` accepts that can appear in spelled-out Chinese numbers. */
const NUMERIC = new Set(Array.from("0123456789〇零一二三四五六七八九十百千万亿兆壹贰叁肆伍陆柒捌玖拾佰仟廿卅"));

function withTone(final: string, tone: string): string {
  return final.slice(0, -1) + tone;
}

function tone(final: string): string {
  return final.slice(-1);
}

function allToneThree(finals: readonly string[]): boolean {
  return finals.every((final) => tone(final) === "3");
}

function isReduplication(word: string): boolean {
  return word.length === 2 && word[0] === word[1];
}

/** Splits a word in two around its shortest search sub-word, as jieba's `cut_for_search` finds it. */
export function splitWord(word: string): [string, string] {
  const parts = cut_for_search(word, true);
  // Python's sort is stable: the first shortest sub-word wins.
  const first = [...parts].sort((a, b) => a.length - b.length)[0] ?? word;
  return word.indexOf(first) === 0 ? [first, word.slice(first.length)] : [word.slice(0, word.length - first.length), first];
}

function neutralSandhi(word: string, pos: string, input: string[]): string[] {
  if (MUST_NOT_NEUTRAL.has(word)) return input;
  let finals = [...input];
  const chars = Array.from(word);
  const last = finals.length - 1;
  // Reduplicated nouns, verbs and adjectives: 奶奶, 试试.
  for (let j = 1; j < chars.length; j++) {
    if (chars[j] === chars[j - 1] && "nva".includes(pos[0] ?? "")) finals[j] = withTone(finals[j]!, "5");
  }
  const ge = chars.indexOf("个");
  const end = chars[chars.length - 1] ?? "";
  const beforeEnd = chars[chars.length - 2] ?? "";
  if ("吧呢啊呐噻嘛吖嗨呐哦哒滴哩哟喽啰耶喔诶".includes(end)) {
    finals[last] = withTone(finals[last]!, "5");
  } else if ("的地得".includes(end)) {
    finals[last] = withTone(finals[last]!, "5");
  } else if (chars.length === 1 && "了着过".includes(word) && ["ul", "uz", "ug"].includes(pos)) {
    finals[last] = withTone(finals[last]!, "5");
  } else if (chars.length > 1 && "们子".includes(end) && ["r", "n"].includes(pos)) {
    finals[last] = withTone(finals[last]!, "5");
  } else if (chars.length > 1 && "上下".includes(end) && ["s", "l", "f"].includes(pos)) {
    finals[last] = withTone(finals[last]!, "5");
  } else if (chars.length > 1 && "来去".includes(end) && "上下进出回过起开".includes(beforeEnd)) {
    finals[last] = withTone(finals[last]!, "5");
  } else if ((ge >= 1 && (NUMERIC.has(chars[ge - 1]!) || "几有两半多各整每做是".includes(chars[ge - 1]!))) || word === "个") {
    const index = Math.max(0, ge);
    finals[index] = withTone(finals[index]!, "5");
  } else if (MUST_NEUTRAL.has(word) || MUST_NEUTRAL.has(chars.slice(-2).join(""))) {
    finals[last] = withTone(finals[last]!, "5");
  }

  const [head, tail] = splitWord(word);
  const parts = [finals.slice(0, head.length), finals.slice(head.length)];
  [head, tail].forEach((part, i) => {
    const sub = parts[i]!;
    if (sub.length && (MUST_NEUTRAL.has(part) || MUST_NEUTRAL.has(Array.from(part).slice(-2).join("")))) {
      sub[sub.length - 1] = withTone(sub[sub.length - 1]!, "5");
    }
  });
  finals = [...parts[0]!, ...parts[1]!];
  return finals;
}

function buSandhi(word: string, input: string[]): string[] {
  const finals = [...input];
  const chars = Array.from(word);
  if (chars.length === 3 && chars[1] === BU) {
    // 看不懂
    finals[1] = withTone(finals[1]!, "5");
  } else {
    chars.forEach((ch, i) => {
      // 不 before a fourth tone rises: 不怕
      if (ch === BU && i + 1 < chars.length && tone(finals[i + 1]!) === "4") finals[i] = withTone(finals[i]!, "2");
    });
  }
  return finals;
}

function yiSandhi(word: string, input: string[]): string[] {
  const finals = [...input];
  const chars = Array.from(word);
  if (chars.includes(YI) && chars.every((ch) => ch === YI || NUMERIC.has(ch)) && !chars.some((ch) => "十百千万亿".includes(ch))) {
    // A sequence of digits: 一零零, 二一零. Counted numbers still change: 一百 yì bǎi, 一万 yí wàn.
    return finals;
  }
  if (chars.length === 3 && chars[1] === YI && chars[0] === chars[2]) {
    // 看一看
    finals[1] = withTone(finals[1]!, "5");
  } else if (word.startsWith("第一")) {
    finals[1] = withTone(finals[1]!, "1");
  } else {
    chars.forEach((ch, i) => {
      if (ch !== YI || i + 1 >= chars.length) return;
      if (["4", "5"].includes(tone(finals[i + 1]!))) finals[i] = withTone(finals[i]!, "2"); // 一段
      else if (!PUNC.includes(chars[i + 1]!)) finals[i] = withTone(finals[i]!, "4"); // 一天
    });
  }
  return finals;
}

function threeSandhi(word: string, input: string[]): string[] {
  let finals = [...input];
  const length = Array.from(word).length;
  if (length === 2 && allToneThree(finals)) {
    finals[0] = withTone(finals[0]!, "2");
  } else if (length === 3) {
    const [head] = splitWord(word);
    if (allToneThree(finals)) {
      if (head.length === 2) {
        // 蒙古/包
        finals[0] = withTone(finals[0]!, "2");
        finals[1] = withTone(finals[1]!, "2");
      } else if (head.length === 1) {
        // 纸/老虎
        finals[1] = withTone(finals[1]!, "2");
      }
    } else {
      const parts = [finals.slice(0, head.length), finals.slice(head.length)];
      parts.forEach((sub, i) => {
        if (allToneThree(sub) && sub.length === 2) {
          // 所有/人
          sub[0] = withTone(sub[0]!, "2");
        } else if (i === 1 && !allToneThree(sub) && tone(sub[0] ?? "0") === "3" && tone(parts[0]!.at(-1) ?? "0") === "3") {
          // 好/喜欢
          parts[0]![parts[0]!.length - 1] = withTone(parts[0]!.at(-1)!, "2");
        }
      });
      finals = [...parts[0]!, ...parts[1]!];
    }
  } else if (length === 4) {
    // An idiom as two two-character words.
    finals = [finals.slice(0, 2), finals.slice(2)].flatMap((sub) => (allToneThree(sub) ? [withTone(sub[0]!, "2"), ...sub.slice(1)] : sub));
  }
  return finals;
}

/** Applies 不, 一, neutral-tone and third-tone sandhi to one word's finals. */
export function modifiedTone(word: string, pos: string, finals: string[]): string[] {
  if (finals.length !== Array.from(word).length) return finals;
  let out = buSandhi(word, finals);
  out = yiSandhi(word, out);
  out = neutralSandhi(word, pos, out);
  out = threeSandhi(word, out);
  return out;
}

function mergeBu(seg: Segment[]): Segment[] {
  const out: Segment[] = [];
  seg.forEach(([word, pos], i) => {
    let merged = word;
    if (!X_ENG.has(pos) && i > 0 && seg[i - 1]![0] === BU) merged = BU + word;
    const nextPos = seg[i + 1]?.[1];
    if (merged !== BU || nextPos === undefined || X_ENG.has(nextPos)) out.push([merged, pos]);
  });
  return out;
}

function mergeYi(seg: Segment[]): Segment[] {
  const first: Segment[] = [];
  for (let i = 0; i < seg.length; i++) {
    const [word, pos] = seg[i]!;
    const prev = seg[i - 1];
    const next = seg[i + 1];
    if (prev && next && word === YI && prev[0] === next[0] && prev[1] === "v" && !X_ENG.has(next[1])) {
      // 听 一 听 → 听一听
      first[first.length - 1] = [first.at(-1)![0] + YI + next[0], first.at(-1)![1]];
      i++;
    } else {
      first.push([word, pos]);
    }
  }
  const out: Segment[] = [];
  for (const [word, pos] of first) {
    if (out.length && out.at(-1)![0] === YI && !X_ENG.has(pos)) out[out.length - 1] = [YI + word, out.at(-1)![1]];
    else out.push([word, pos]);
  }
  return out;
}

function mergeReduplication(seg: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const [word, pos] of seg) {
    if (out.length && word === out.at(-1)![0] && !X_ENG.has(pos)) out[out.length - 1] = [out.at(-1)![0] + word, out.at(-1)![1]];
    else out.push([word, pos]);
  }
  return out;
}

function mergeThreeTones(seg: Segment[], finalsOf: (word: string) => string[], adjacent: boolean): Segment[] {
  const finals = seg.map(([word, pos]) => (X_ENG.has(pos) ? ["0"] : finalsOf(word)));
  const out: Segment[] = [];
  const mergedLast: boolean[] = seg.map(() => false);
  seg.forEach(([word, pos], i) => {
    const prev = finals[i - 1];
    const both = prev !== undefined && (adjacent
      ? tone(prev.at(-1) ?? "0") === "3" && tone(finals[i]![0] ?? "0") === "3"
      : allToneThree(prev) && allToneThree(finals[i]!));
    if (!X_ENG.has(pos) && i > 0 && both && !mergedLast[i - 1]) {
      const previous = seg[i - 1]![0];
      if (!isReduplication(previous) && Array.from(previous).length + Array.from(word).length <= 3) {
        out[out.length - 1] = [out.at(-1)![0] + word, out.at(-1)![1]];
        mergedLast[i] = true;
        return;
      }
    }
    out.push([word, pos]);
  });
  return out;
}

function mergeEr(seg: Segment[]): Segment[] {
  const out: Segment[] = [];
  seg.forEach(([word, pos], i) => {
    if (i > 0 && word === "儿" && out.length && !X_ENG.has(out.at(-1)![1])) out[out.length - 1] = [out.at(-1)![0] + word, out.at(-1)![1]];
    else out.push([word, pos]);
  });
  return out;
}

/** Re-joins segments jieba splits in ways that would break sandhi: 不/一 with their word, 听一听, 儿. */
export function preMergeForModify(seg: Segment[], finalsOf: (word: string) => string[]): Segment[] {
  let out = mergeBu(seg);
  out = mergeYi(out);
  out = mergeReduplication(out);
  out = mergeThreeTones(out, finalsOf, false);
  out = mergeThreeTones(out, finalsOf, true);
  return mergeEr(out);
}
