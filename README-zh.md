<p align="center">
  <img src="public/spiralmaic-logo-horizontal.png" alt="SpiralMAIC" width="520" />
</p>

<p align="center">
  <strong>学一遍。忘一点。再讲回来。然后真的记住。</strong>
</p>

<p align="center">
  <a href="https://github.com/YizukiAme/SpiralMAIC/actions/workflows/ci.yml"><img src="https://github.com/YizukiAme/SpiralMAIC/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4cad66.svg" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README-zh.md">简体中文</a>
</p>

![SpiralMAIC 学习闭环](assets/spiralmaic-loop-zh.svg)

## 课结束了，记忆可没结束

大多数 AI 课堂都是一次性的：生成一门课，上完，关掉，然后再也想不起它躺在哪。

**SpiralMAIC 想给课堂续个命。** 它记得这堂课讲了什么，也允许记忆自然变淡；等到真的值得
回来复习时，再把你叫回来。然后剧情反转：AI 不讲了，**这次换你坐到老师的位置上。**

## AI 同学已经准备好为难你了

进入 **Reverse Challenge**，你会对着一份故意写得很简略的复习骨架，用自己的话把知识
讲回来。AI 同学会认真听，也会追问、故意犯错、让你换个例子；真卡住了，AI 助教再出来
搭把手——只救场，不抢答。

而且这不是一个孤零零的题库，也不是套了皮的聊天框。它就发生在原来的课堂播放器里。

> 幻灯片上没有标准答案，也没有蒙一个选项就跑的机会。只有你、这个概念，和几位
> 好奇得有点过分的 AI 同学。

## 它首先得是一间真的 AI 课堂

<table>
  <tr>
    <td width="33%"><img src="assets/slides.gif" alt="AI 生成课堂幻灯片" /></td>
    <td width="33%"><img src="assets/discussion.gif" alt="多智能体课堂讨论" /></td>
    <td width="33%"><img src="assets/interactive.gif" alt="互动课堂场景" /></td>
  </tr>
  <tr>
    <td align="center"><strong>知识先变成好课件</strong></td>
    <td align="center"><strong>老师同学都到场</strong></td>
    <td align="center"><strong>该互动时真的能动</strong></td>
  </tr>
</table>

幻灯片、测验、互动场景、PBL、白板、语音、编辑和导出都还在。SpiralMAIC 只是坚决
不让这些东西在“课程完成”之后开始吃灰。

## 一圈大概是这样

1. **先上正课。** 从一个主题、PDF 或其他材料开始。
2. **过一阵再回来。** 记忆慢慢变淡，课程卡片也会悄悄换颜色。
3. **交换座位。** 打开 Reverse Challenge，换你给 AI 同学上课。
4. **接受追问。** 疑问、误区、迁移案例，还有有边界的助教救场。
5. **看看哪里真会了。** 得到讲解、解疑、迁移、纠错四个维度的报告。
6. **做下一件最有用的事。** 晚点再复习、回放挑战，或者做一份针对性的教学材料。

## 让这一圈转起来的小东西

- **会呼吸的记忆** —— 每个概念有自己的半衰期，不拿一个“已完成”糊弄整门课。
- **真的有一班同学** —— 每门课自己生成学生和助教，挑战时还是原班人马。
- **评价不是拍脑袋** —— 好和不好都能指回对话、页面和事实错误。
- **教学材料工作台** —— 视觉简报、思维导图、学习指南、FAQ、闪卡、测验，想换口味就换。
- **下课还能加时** —— 再问一个好问题，它可以直接长成一张新课件。
- **Demo 时间机器** —— 快进遗忘过程，但不会把演示数据混进你的正式记录。

## 跑起来

准备 Node.js `>= 22.19 < 23`、pnpm 10、PostgreSQL，再选一个云端或本地模型服务。

```bash
git clone https://github.com/YizukiAme/SpiralMAIC.git
cd SpiralMAIC
corepack enable
pnpm install
cp .env.example .env.local
cp openmaic.example.yml openmaic.yml
pnpm db:up
```

在 `.env.local` 中写入本地数据库地址：

```env
DATABASE_URL=postgres://openmaic:openmaic-dev@127.0.0.1:5432/openmaic
```

启动前，把模型服务的 Key 放进 `.env.local`：

```env
OPENAI_API_KEY=sk-...
```

在 `openmaic.yml` 的 `slots.llm` 里选择模型：

```yaml
providers:
  openai:
    preset: openai
    apiKey: ${OPENAI_API_KEY}
slots:
  llm: openai:gpt-5.5
```

从旧版升级时，把 `server-providers.yml` 里的服务和原先的 `*_MODELS`、`DEFAULT_MODEL`、`MODEL_FALLBACK` 配置迁到 `openmaic.yml` 或「模型设置」。密钥仍可通过 `${OPENAI_API_KEY}` 在 YAML 中引用。[模型配置迁移指南](packages/docs/content/docs/configuration.zh-cn.mdx)

也可以不创建 YAML，
直接在应用的模型服务设置里配置。设置现在跟着服务器走：换个浏览器也不用重填，
请求里不用再夹带 API Key。

```bash
pnpm dev
```

然后打开 [http://localhost:3000](http://localhost:3000)，生成一门课，开始转第一圈。
如果浏览器里留有旧版课程或学习记录，SpiralMAIC 会先问你是否导入到当前服务器。
可以点“稍后”，再从设置里回来；浏览器原件会保留，中断后也能接着导入。

Gemini、Anthropic、Bedrock、DeepSeek、Qwen、Kimi、MiniMax、GLM、小米 MiMo、
OpenRouter、Ollama、Lemonade 等也都可以用。配置清单见
[`openmaic.example.yml`](openmaic.example.yml) 和 [`.env.example`](.env.example)。

**使用自己的 ChatGPT 订阅（预览）**　单人部署可使用自己的 ChatGPT 套餐生成课程、参与课堂对话。支持 macOS、Linux 和挂载了持久化数据卷的 Docker。按上面的步骤配置 PostgreSQL，在 `.env.local` 中添加以下设置。

```dotenv
OPENMAIC_CHATGPT_PLAN_ENABLED=true
OWNER_SINGLE_USER=true
OPENMAIC_PUBLISH_ADDRESS=127.0.0.1
```

运行 `pnpm dev --hostname 127.0.0.1`，或使用只向本机发布端口的 Docker Compose。用浏览器打开 `http://127.0.0.1:3000`，进入「设置 → 模型服务 → ChatGPT Plan (Preview)」，点击「使用 ChatGPT 继续」。授权后，账户可用的模型会加入列表。可以选为默认模型，也可以只用于某个课程环节。达到套餐上限时，生成会暂停，并提供用量管理入口。SSH 部署请将应用端口转发到本机，再从该端口打开设置。此模式限单人使用，请保持端口仅本机可达。

该预览支持流式文本和自定义函数工具。生成图片、语音等功能继续使用各自的服务配置。账户用量和撤销授权见 [ChatGPT 用量设置](https://chatgpt.com/settings/usage)，支持范围见 [OpenAI 预览说明](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)。

课堂聊天和 teach-back 现在统一走 Pi：Classroom 模型需要支持工具调用，Gemini 请用
原生 Google 提供商。旧配置里如果留着 `NEXT_PUBLIC_PI_CHAT_ENABLED`，可以删掉了。

<details>
<summary><strong>Docker、持久化和生产部署</strong></summary>

直接构建生产版本：

```bash
pnpm build
pnpm start
```

默认由网页服务一起处理后台任务。用源码部署时，如果想把任务单独跑起来，
给网页服务设置 `OPENMAIC_RUNTIME_MODE=external`，在同一目录另开终端运行
`pnpm run runtime`。两个进程共用 PostgreSQL、持久化的 `data/` 目录、实例密钥、
模型配置和功能开关。后台进程会读取 `.env.local`，请保持它运行，否则新课程会一直排队。
想切回去，停掉后台进程，把网页服务改为 `OPENMAIC_RUNTIME_MODE=embedded` 后重启即可。

或者用 Docker：

```bash
docker compose up --build
```

Docker Compose 默认包含 PostgreSQL；隔离 MP4 渲染服务是可选项。
课程在服务器生成，关掉标签页也能继续；部署请使用常驻 Node 进程或容器。
备份时一起保存 PostgreSQL 和 `data/`，包括保护已保存 Key 的 `instance-secret.key`。
使用 YAML 配置时，将自己的 `openmaic.yml` 挂载到容器里。
细节见[存储说明](packages/@openmaic/storage/README.md)和
[渲染服务说明](render-service/README.md)。

当前服务器版不支持 Vercel 的无服务器 Next.js 部署；生成任务和学习记录需要常驻服务。

公共部署应设置 `ACCESS_CODE`；未设置时，本地实例仍可直接使用。启用后，浏览器验证
最长保留七天，之后需要重新输入。兼容性和回滚说明见 [v0.4 升级指南](UPGRADING-v0.4.md)。

网络较慢时，可通过 `ALPINE_MIRROR`（Alpine 镜像站主机名）和 `NPM_REGISTRY`
（完整 npm registry URL）加速 Docker 构建：

```sh
ALPINE_MIRROR=mirrors.tuna.tsinghua.edu.cn \
NPM_REGISTRY=https://registry.npmmirror.com \
docker compose up --build
```

只使用公共镜像地址；Docker 可能把构建参数保留在镜像元数据中。

</details>

<details>
<summary><strong>我想拆开看看 / 改点东西</strong></summary>

Spiral 自己的部分很好找：

| 路径 | 里面有什么 |
| --- | --- |
| `app/classroom/[id]/revisit/` | Reverse Challenge 课堂 |
| `components/revisit/` | 复盘面板、报告、教学材料工作台和阅读器 |
| `lib/revisit/` | 记忆、考纲、证据、评分、挑战及正式／Demo 存储 |
| `lib/overtime/` | 课后加时课件 |
| `eval/revisit-judge/` | 报告稳定性评测 |

常用检查：

```bash
pnpm check
pnpm lint
pnpm typecheck
pnpm typecheck:e2e
pnpm check:i18n-keys
pnpm test
pnpm build
```

</details>

## License

[MIT](LICENSE)。SpiralMAIC 基于 OpenMAIC 开发，并保留其原有版权说明和署名。
