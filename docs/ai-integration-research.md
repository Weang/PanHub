# AI 接入调研：mediary-scout 的 AI 用法 + Kilo 免费网关 + PanHub 落地方案

> 调研日期：2026-12-13
> 结论先行：**Kilo 网关免 key 可用（已实测，cost:0）**。但 mediary-scout 的核心不是"用 AI 解析一个文件名"，而是**用 LLM 驱动一个带工具循环（tool loop）的 Agent**，让它自己搜索、挑资源、转存、读回验证、整理。PanHub 若照搬整套 Agent 成本很高；** Recommended：先做一个轻量版——只把 LLM 用在"当前正则搞不定的识别/选片判断"上**，作为现有规则引擎的补充而非替代。

---

## 一、mediary-scout 到底怎么用 AI

### 1.1 入口模型配置（与用户给的信息完全一致）

`packages/workflow/src/agent-model.ts`：

```ts
export const FREE_LLM_PRESET = {
  baseURL: "https://api.kilo.ai/api/gateway",
  modelId: "nvidia/nemotron-3-ultra-550b-a55b:free",
};
```

- 用 Vercel AI SDK 的 `@ai-sdk/openai-compatible`，**标准 OpenAI `/chat/completions` 协议**；
- `apiKey` 可选：Kilo 免费池**无需 key**；自模型的 key 同时发 `Authorization: Bearer` 和 `api-key` 两种头；
- 出厂默认：三键全空 → 回落到免费池（开箱即用）；
- **重要踩坑**（代码里专门写了 60 行处理）：Kilo/OpenRouter 这类网关在上游过载时会返回 **HTTP 200 但 body 是 `{"error":{"code":503}}`**，必须包一层 fetch，把这种"假成功"转成真实非 2xx，否则 AI SDK 报 `Invalid JSON response` 且不会重试。

### 1.2 AI 用在哪：一个"工具循环 Agent"，不是简单调用

架构（`docs/architecture-deep-dive.md`）核心：

```
代码负责 what cannot be wrong（权限/范围/持久化/通知）
LLM 负责 what requires judgment（语义匹配/质量控制/去重选择）
```

LLM 在一个 `TaskSandbox`（权限笼）里，通过 `generateText({ tools })` 自主循环，可用工具约 13 个：

- `searchResources(keyword)` — 搜 PanSou
- `viewResourceSnapshot()` — 看系统预搜的候选（只给 `id` + `title`，**隐藏真实 URL**）
- `transferCandidate(id)` — 转存某候选
- `inspectStaging()` / `inspectTargetDir()` — 读回网盘真实文件列表（**Force-reread**：写操作后强制重读，不信自己的预测）
- `moveToSeason({moves})` — 按季分发文件
- `deleteFiles` / `discardStaging` / `markObtained` / `finish` / `reportNoCoverage`

关键设计：
- **Agent 只看 `{id,title}`**，真实分享链接存在旁路 `CandidateRegistry`，Agent 碰不到 → 防止它泄露/乱用 URL；
- **把错误当证据**：工具被 Guard 拒绝时返回 `{error:"..."}` 文本，让 LLM 自己读懂并调整，而不是抛异常中断；
- **三层停止条件**：步数上限（50）、重复循环检测、账号级阻塞（配额/VIP/鉴权）；
- **代码不信任 Agent 自述**：转存尝试、候选快照都从 adapter 取真实值；decisions 由代码组装；暂存区清理是确定性的（Agent 出 bug 也兜底）；
- 停止宁可"证据驱动"：每步要求 `Evidence → Facts → Decision`。

### 1.3 "AI 识别"具体识别什么

它的提示词（`references/02-global-constraints.md`、`acquisition-v2/task-agents.ts`）让 LLM 判断：

1. **候选资源与目标的语义匹配**：标题里 `❤️变形金刚2 (2009)` 是否就是要找的片，防止翻拍/合集/错片；
2. **集号覆盖**：从标题与文件名语义判断"这个包是不是真的覆盖 S01E01–E08"，而不是靠硬编码正则；**明确禁止写 glue 脚本去 parse 数字**（例如把 2026 误当 E20）；
3. **透明 vs 黑盒资源决策**：标题写明分辨率/大小/压制组的"透明资源"可直接选并停；模糊的"黑盒资源"仅在无透明资源时兜底，且落地后必须验证；
4. **按季分发/去重**：综艺多季包拆到对应季目录，同集多版本保留最优、大的留下；
5. **中文字幕兜底**：电影场景下找不到中字版本时，只要确认是正确影片也落地，并标记"可能无中文字幕"；
6. **超前集（provider-ahead）**：整季包里含 TMDB 尚未标记的集时也保留并标记。

一句话：**它的 AI 是"总管式 Agent"**，把整个"搜→转→验→理"流程交给 LLM 决策，代码只做护栏和兜底。

---

## 二、Kilo 网关实测（本次真实请求）

```
POST https://api.kilo.ai/api/gateway/chat/completions
（无 Authorization 头）
{
  "model": "nvidia/nemotron-3-ultra-550b-a55b:free",
  "messages": [{"role":"user","content":"只回复两个字：可用"}],
  "max_tokens": 20
}
```

返回（节选）：

```json
{"choices":[{"message":{"content":"可用","role":"assistant", ...}}],
 "usage":{"prompt_tokens":24,"completion_tokens":20,"cost":0, ...}}
```

**结论**：
- 免 key、标准 OpenAI 格式、中文正常、`cost: 0`；
- 该模型带 `reasoning` 字段（推理模型），中文良好；
- 注意上文提到的 **HTTP 200 + `{error}` 假成功**必须处理；
- 免费池不稳定是有可能的（上游拥塞/限流），**不能作为关键路径的唯一依赖**，要有规则引擎兜底。

---

## 三、PanHub 落地方案（怎么写）

PanHub 现状：已有规则引擎（`resource.parser.js` 解析季集、`pickResource`/`selectCandidates` 选优、`fileNaming.js` 命名、`identifyMedia` 用 TMDB 识别）。最近踩的坑（综艺"更至12.13"识别不出整季包、年份 ±1 误杀）正是**规则引擎的边界**——这类"语义判断"就是 AI 最适合补位的地方。

### 3.1 推荐架构：AI 作为"可选增强层"，规则先行、AI 兜底

```
                       ┌─────────────────────────────┐
                       │  现有规则引擎（不变）        │
搜索 → 候选 ──────────▶ │  parse / pick / organize     │ ──▶ 成功 → 继续
                       └──────────┬──────────────────┘
                                  │ 规则判定失败/歧义时
                                  ▼
                       ┌─────────────────────────────┐
                       │  LLM Adapter（新）           │
                       │  aiIdentify / aiPick / aiMap │ ──▶ 结构化 JSON
                       └──────────┬──────────────────┘
                                  │ 结果校验（防幻觉）
                                  ▼
                       回到规则引擎的后续流程
```

原则：
1. **规则先跑**，只在"解析失败 / 多个候选难分 / 集号映射不确定"时调 AI；
2. AI 只输出**结构化小 JSON**（用 JSON 模式 / 严格提示词 + 校验），不让它执行任何副作用；
3. AI 结果必须过**确定性校验**（例如返回的集号必须落在 TMDB 已播范围、候选 id 必须在本次搜索结果里）；
4. 失败/超时/无配置 → 静默回落到现有行为，**绝不让 AI 成为单点故障**。

### 3.2 具体代码位置（PanHub 现有结构）

按项目约定"所有外部服务走 `backend/src/adapters/`"：

| 新增/改动 | 文件 | 作用 |
|---|---|---|
| 新增 | `backend/src/adapters/ai/LlmAdapter.js` | 封装 OpenAI 兼容 `/chat/completions`，含假成功状态码修正、超时、重试、JSON 解析 |
| 新增 | `backend/src/adapters/ai/index.js` | 导出工厂 + `configured` 能力声明 |
| 新增 | `backend/src/utils/aiPrompts.js` | 三个场景的提示词模板 + 输出 JSON schema |
| 改动 | `backend/src/modules/settings/settings.service.js` | 加 `ai.enabled/baseUrl/model/apiKey` 设置项（apiKey 用 secret 类型） |
| 改动 | `backend/src/modules/ingest/ingest.service.js` | `pickResource` 规则失败时调用 `aiPick` |
| 改动 | `backend/src/modules/follow/follow.service.js` | `selectCandidates` 无候选时调用 `aiPick`（补缺/追更） |
| 改动 | `backend/src/modules/transfer/transfer.analyze.service.js` | `identifyMedia` TMDB 失败时用 `aiIdentify` 生成候选查询词 |
| 改动 | `backend/src/modules/ingest/ingest.service.js`（`buildOrganizePlan`） | 解析不出季集时把文件名交给 `aiMapEpisodes`，仅在返回可信映射时采用 |
| 新增 | `backend/test/llm-adapter.test.js` 等 | mock fetch 测协议/假成功/JSON 校验/回落 |

### 3.3 LlmAdapter 核心代码（可直接用）

```js
// backend/src/adapters/ai/LlmAdapter.js
import { getSetting } from '../../modules/settings/settings.service.js';

const DEFAULT = {
  baseUrl: 'https://api.kilo.ai/api/gateway',
  model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
};

// 关键：Kilo/OpenRouter 会 200 OK 但 body 是 {error:{code:503}} —— 修成真状态码
function normalizeFakeSuccess(resp, body) {
  if (resp.ok && !Array.isArray(body.choices) && body.error?.message) {
    const code = Number(body.error.code ?? body.error.status);
    return Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502;
  }
  return resp.status;
}

export class LlmAdapter {
  constructor({ baseUrl, model, apiKey, fetchImpl = globalThis.fetch } = {}) {
    this.baseUrl = (baseUrl || DEFAULT.baseUrl).replace(/\/+$/, '');
    this.model = model || DEFAULT.model;
    this.apiKey = apiKey || '';
    this.fetch = fetchImpl;
  }
  get configured() { return Boolean(this.baseUrl && this.model); }

  async chat(messages, { maxTokens = 512, json = false, timeoutMs = 30000 } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = { 'Content-Type': 'application/json' };
      // 免费池不要发 key；自模型两种头都带（与 mediary-scout 一致）
      if (this.apiKey) { headers.Authorization = `Bearer ${this.apiKey}`; headers['api-key'] = this.apiKey; }
      const body = { model: this.model, messages, max_tokens: maxTokens };
      if (json) body.response_format = { type: 'json_object' }; // Kilo 桥接 OpenAI 协议，通常支持
      const resp = await this.fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal,
      });
      const text = await resp.text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { throw new Error(`LLM 返回非 JSON (HTTP ${resp.status})`); }
      const status = normalizeFakeSuccess(resp, parsed);
      if (status >= 400) throw new Error(`LLM 上游错误 ${status}: ${parsed.error?.message || text.slice(0, 200)}`);
      const content = parsed.choices?.[0]?.message?.content;
      if (!content) throw new Error('LLM 返回空内容');
      return json ? JSON.parse(content) : content;
    } finally { clearTimeout(timer); }
  }
}

export function createLlmAdapter() {
  return new LlmAdapter({
    baseUrl: getSetting('ai.baseUrl') || DEFAULT.baseUrl,
    model: getSetting('ai.model') || DEFAULT.model,
    apiKey: getSetting('ai.apiKey') || '', // 走 secret 解密
  });
}
```

### 3.4 三个使用场景的提示词与校验

**（A）AI 选片（补规则引擎的洞）** — 当 `pickResource`/`selectCandidates` 返回空或只有模糊候选时：

```
system: 你是影视资源筛选助手。只输出 JSON，不要解释。
user: 目标：{title}（{year}），需要覆盖 {season} 季的缺失集 {episodes}。
      候选（id + 标题 + 网盘类型 + 分辨率）：{json}
      选择能确认覆盖目标、且能转存的最多 3 个候选 id；无法确认就返回空数组。
      {"picks":[{"id":"...","reason":"..."}]}
```
校验：`id` 必须在输入候选集合内；否则丢弃。AI 结果只用于**排序/放宽**，不绕过"只夸克""最低分辨率"等硬规则。

**（B）AI 集号映射（补综艺/日期命名）** — 当 `buildOrganizePlan` 解析不出集号时：

```
system: 你是文件名分析助手。只输出 JSON。
user: 剧名 {title}，TMDB 该剧已播出集及其 air_date 列表：{episodes}。
      文件列表（文件名 + 大小）：{files}
      为每个视频文件给出它对应的 SxxEyy；无法确认的给 null。绝不猜测。
      {"map":[{"file":"...","season":4,"episode":1}]}
```
校验：`episode` 必须在 TMDB 已播集合内；不在则置 null 并保持原名跳过（与现有"绝不猜集号"一致）。

**（C）AI 识别片名（补 identifyMedia）** — TMDB 搜索失败时用 LLM 从奇怪的文件夹名/分享标题里提炼候选查询词（原名/英文/别名），再回 TMDB 搜索；**不让 LLM 直接编造 TMDB ID**。

### 3.5 设置项与隐私

- 设置页新增"AI 增强（可选）"：开关、Base URL（默认 Kilo）、模型名、API Key（可空）；
- **默认关闭或"仅失败时启用"**，避免正常路径也产生外部请求；
- README / 设置页明确提示：**开启后，搜索关键词、任务内容、候选标题、文件名会发送给 Kilo 及其上游模型提供商**（这是 mediary-scout README 里也写明的隐私事实）；
- apiKey 走 `system_setting` secret 加密 + 日志脱敏（PanHub 现有约定）。

### 3.6 成本与风险

- Kilo 免费池：`cost:0`，但**免费意味着不稳定**；只做兜底且要有重试/超时（建议 20–30s）/降级；
- 幻觉风险：必须做 3.4 的确定性校验；AI 永远不能执行转存/删除，只输出建议；
- 延迟：LLM 调用 2–15s，只在规则失败时触发，不影响主流程体验；
- 不作为唯一依赖：规则引擎仍是主干，AI 是"最后一公里"的补充。

---

## 四、如果完全照搬 Agent 模式（不推荐，供参考）

要把 mediary-scout 那套 tool-loop Agent 搬进 PanHub，需要：
- 引入 `@ai-sdk/ai` + `@ai-sdk/openai-compatible` 依赖（PanHub 是 Express + 原生 fetch，可只装 openai-compatible 或直接用 fetch 手写 tool loop）；
- 实现 Sandbox（13 个受限工具 + 8 层 Guard）、CandidateRegistry（隐藏真实 URL）、Force-reread、三层停止条件；
- 把任务队列从"固定步骤"改成"LLM 驱动的循环"，并全部状态落库可恢复。

工作量大、且会**推翻 PanHub 现有稳定的规则引擎**。以 PanHub 当前定位（内网单用户自用、P4 不做、只做缺陷修复打磨），**建议只做 3.1–3.5 的轻量增强**，把最近反复踩的"综艺识别/集号映射/选片"这类语义判断交给 AI 兜底即可。

---

## 五、下一步（如果你要我做）

1. 加 `ai.*` 设置项与 `LlmAdapter` + 单测（含假成功状态码修正）；
2. 先在**补缺无候选**和**整理解析不出集号**两处接入 AI 兜底（这两个是最近真实痛点）；
3. 加一个"AI 增强"开关，默认关，设置页写清隐私提示；
4. 实测一轮：用「现在就出发」和「伟大的长征」验证 AI 兜底效果。
